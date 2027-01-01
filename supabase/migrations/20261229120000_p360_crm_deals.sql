-- p360: the CRM, step 1. Deals on a board, tags on customer cards, and a list
-- of everyone who wrote to a channel. Ultimate only (crm_allowed, p337).
-- Additive; the old web keeps working, so run this before the new web starts.
--
-- A deal never copies a person's name. It points at their customer card, and
-- when that card goes (last chat deleted, channel disconnected) the deal stays
-- with its title and value, so the sales numbers don't change.

-- ------------------------------------------------------------------ tables

alter table public.customer_cards add column if not exists tags text[] not null default '{}';
create index if not exists customer_cards_tags on public.customer_cards using gin (tags);

create table if not exists public.crm_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  created_at timestamptz not null default now()
);

-- Every board has one Won and one Lost, always last. The rest are open.
create table if not exists public.deal_stages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  kind text not null default 'open' check (kind in ('open', 'won', 'lost')),
  position int not null default 0
);
create index if not exists deal_stages_workspace on public.deal_stages (workspace_id, position);
create unique index if not exists deal_stages_one_end
  on public.deal_stages (workspace_id, kind) where kind <> 'open';

create table if not exists public.deals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  stage_id uuid not null references public.deal_stages(id),
  card_id uuid references public.customer_cards(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  value numeric(14, 2) not null default 0 check (value >= 0),
  assigned_to uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  -- When it came to the stage it is in, and when it was won or lost.
  stage_at timestamptz not null default now(),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists deals_workspace on public.deals (workspace_id, stage_at desc);
create index if not exists deals_card on public.deals (card_id) where card_id is not null;
create index if not exists deals_stage on public.deals (stage_id);

-- ------------------------------------------------------------------ access

-- A deal with a customer follows that customer's channel. One without is for
-- owners, admins, people with all channels, and whoever made it or holds it.
create or replace function public.can_use_deal(p_workspace uuid, p_card uuid, p_assigned uuid, p_created uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.crm_allowed(p_workspace) and case
    when p_card is not null then
      coalesce((select public.can_use_channel(k.channel_id) from public.customer_cards k where k.id = p_card), false)
    else exists (
      select 1 from public.workspace_members m
       where m.workspace_id = p_workspace and m.user_id = auth.uid() and m.status = 'active'
         and (m.role in ('owner', 'admin') or m.all_channels or auth.uid() in (p_assigned, p_created)))
  end;
$$;

alter table public.crm_settings enable row level security;
alter table public.deal_stages enable row level security;
alter table public.deals enable row level security;

drop policy if exists crm_settings_read on public.crm_settings;
create policy crm_settings_read on public.crm_settings
  for select to authenticated using (public.is_workspace_member(workspace_id) and public.crm_allowed(workspace_id));
drop policy if exists deal_stages_read on public.deal_stages;
create policy deal_stages_read on public.deal_stages
  for select to authenticated using (public.is_workspace_member(workspace_id) and public.crm_allowed(workspace_id));
drop policy if exists deals_read on public.deals;
create policy deals_read on public.deals
  for select to authenticated using (public.can_use_deal(workspace_id, card_id, assigned_to, created_by));

-- Reading only. Every change goes through the functions below.
revoke all on public.crm_settings, public.deal_stages, public.deals from public, anon, authenticated;
grant select on public.crm_settings, public.deal_stages, public.deals to authenticated;
grant all on public.crm_settings, public.deal_stages, public.deals to service_role;

-- ---------------------------------------------------------- board settings

create or replace function public.crm_check(p_workspace uuid, p_manage boolean default false)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_workspace_member(p_workspace) then
    raise exception 'You do not have access to this team.' using errcode = '42501';
  end if;
  if not public.crm_allowed(p_workspace) then
    raise exception 'The CRM is part of the Ultimate plan.' using errcode = '42501';
  end if;
  if p_manage and public.workspace_role(p_workspace) not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can change this.' using errcode = '42501';
  end if;
end $$;

-- The board's currency and stages. The first visit makes them; p_currency is
-- the web's guess from the visitor's country and only counts then.
create or replace function public.open_crm(p_workspace uuid, p_currency text default 'usd')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_new uuid;
begin
  perform public.crm_check(p_workspace);
  insert into public.crm_settings (workspace_id, currency)
  values (p_workspace, case when p_currency ~ '^[a-z]{3}$' then p_currency else 'usd' end)
  on conflict (workspace_id) do nothing
  returning workspace_id into v_new;
  if v_new is not null then
    insert into public.deal_stages (workspace_id, name, kind, position) values
      (p_workspace, 'New', 'open', 1),
      (p_workspace, 'Interested', 'open', 2),
      (p_workspace, 'Quote sent', 'open', 3),
      (p_workspace, 'Won', 'won', 100),
      (p_workspace, 'Lost', 'lost', 101);
  end if;
  return jsonb_build_object(
    'currency', (select currency from public.crm_settings where workspace_id = p_workspace),
    'can_manage', public.workspace_role(p_workspace) in ('owner', 'admin'),
    'stages', (select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind) order by s.position, s.id)
                 from public.deal_stages s where s.workspace_id = p_workspace));
end $$;

-- p_stages: the whole list in order, [{"id": uuid or null, "name": text}].
-- No id = a new open stage. An open stage left out is removed, once it is
-- empty. Won and Lost can be renamed but never go away.
create or replace function public.save_crm_settings(p_workspace uuid, p_currency text, p_stages jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_keep uuid[];
  v_row record;
begin
  perform public.crm_check(p_workspace, true);
  -- One save at a time per board.
  perform 1 from public.crm_settings where workspace_id = p_workspace for update;
  if not found then
    raise exception 'Open the CRM first.' using errcode = '22023';
  end if;
  if p_currency is null or p_currency !~ '^[a-z]{3}$' then
    raise exception 'Pick a currency.' using errcode = '22023';
  end if;
  if p_stages is null or jsonb_typeof(p_stages) <> 'array' or jsonb_array_length(p_stages) > 12 then
    raise exception 'A board can have up to 10 stages plus Won and Lost.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_stages) e
              where char_length(btrim(coalesce(e ->> 'name', ''))) not between 1 and 40) then
    raise exception 'Every stage needs a name of up to 40 characters.' using errcode = '22023';
  end if;
  if (select count(*) <> count(distinct lower(btrim(e ->> 'name'))) from jsonb_array_elements(p_stages) e) then
    raise exception 'Two stages have the same name.' using errcode = '22023';
  end if;
  select coalesce(array_agg((e ->> 'id')::uuid), '{}') into v_keep
    from jsonb_array_elements(p_stages) e where nullif(e ->> 'id', '') is not null;
  if exists (select 1 from unnest(v_keep) k
              where not exists (select 1 from public.deal_stages s where s.id = k and s.workspace_id = p_workspace)) then
    raise exception 'The stages changed. Reload the page and try again.' using errcode = '22023';
  end if;
  if exists (select 1 from public.deal_stages s
              where s.workspace_id = p_workspace and s.kind <> 'open' and s.id <> all (v_keep)) then
    raise exception 'Won and Lost cannot be removed.' using errcode = '22023';
  end if;
  if not exists (select 1 from jsonb_array_elements(p_stages) e
                  left join public.deal_stages s on s.id = nullif(e ->> 'id', '')::uuid
                 where coalesce(s.kind, 'open') = 'open') then
    raise exception 'Keep at least one stage before Won.' using errcode = '22023';
  end if;
  if exists (select 1 from public.deals d join public.deal_stages s on s.id = d.stage_id
              where s.workspace_id = p_workspace and s.id <> all (v_keep)) then
    raise exception 'Move the deals out of a stage before you remove it.' using errcode = '22023';
  end if;

  delete from public.deal_stages s where s.workspace_id = p_workspace and s.id <> all (v_keep);
  for v_row in
    select nullif(e ->> 'id', '')::uuid as id, btrim(e ->> 'name') as name, n::int as n
      from jsonb_array_elements(p_stages) with ordinality as x(e, n)
  loop
    if v_row.id is null then
      insert into public.deal_stages (workspace_id, name, position) values (p_workspace, v_row.name, v_row.n);
    else
      update public.deal_stages
         set name = v_row.name,
             position = case kind when 'open' then v_row.n when 'won' then 100 else 101 end
       where id = v_row.id;
    end if;
  end loop;
  update public.crm_settings set currency = p_currency where workspace_id = p_workspace;
  return public.open_crm(p_workspace);
end $$;

-- ------------------------------------------------------------------- deals

-- Make a deal (p_deal null) or change one. p_changes holds only what changed:
-- title, value, stage_id, assigned_to. p_conversation ties it to that chat's
-- customer. Winning a deal makes the person a Customer.
create or replace function public.save_deal(
  p_workspace uuid, p_deal uuid, p_changes jsonb, p_conversation uuid default null)
returns public.deals
language plpgsql security definer set search_path = public as $$
declare
  v public.deals;
  v_stage public.deal_stages;
  v_who uuid;
  v_channel uuid;
begin
  perform public.crm_check(p_workspace);
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;

  if p_deal is not null then
    select * into v from public.deals where id = p_deal and workspace_id = p_workspace for update;
    if v.id is null or not public.can_use_deal(v.workspace_id, v.card_id, v.assigned_to, v.created_by) then
      raise exception 'You do not have access to this deal.' using errcode = '42501';
    end if;
  else
    v.workspace_id := p_workspace;
    v.value := 0;
    v.created_by := auth.uid();
    if not p_changes ? 'stage_id' then
      select id into v.stage_id from public.deal_stages
       where workspace_id = p_workspace and kind = 'open' order by position, id limit 1;
    end if;
  end if;

  if p_deal is null or p_changes ? 'title' then
    v.title := btrim(coalesce(p_changes ->> 'title', ''), E' \n\r\t');
    if char_length(v.title) not between 1 and 120 then
      raise exception 'Give the deal a name of up to 120 characters.' using errcode = '22023';
    end if;
  end if;
  if p_changes ? 'value' then
    v.value := round(coalesce(nullif(p_changes ->> 'value', '')::numeric, 0), 2);
    if v.value = 'NaN'::numeric or v.value not between 0 and 999999999999 then
      raise exception 'That value is not possible.' using errcode = '22023';
    end if;
  end if;

  if p_conversation is not null then
    if not exists (select 1 from public.conversations c where c.id = p_conversation and c.workspace_id = p_workspace) then
      raise exception 'You do not have access to this chat.' using errcode = '42501';
    end if;
    v.card_id := public.customer_card_for(p_conversation);
  end if;

  if p_changes ? 'assigned_to' then
    v.assigned_to := nullif(p_changes ->> 'assigned_to', '')::uuid;
  end if;
  v_who := v.assigned_to;
  if v_who is not null and (p_changes ? 'assigned_to' or p_conversation is not null) then
    select channel_id into v_channel from public.customer_cards where id = v.card_id;
    if v_channel is not null and not public.member_can_use_channel(v_who, v_channel) then
      raise exception 'That person cannot use this channel.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.workspace_members m
                    where m.workspace_id = p_workspace and m.user_id = v_who and m.status = 'active') then
      raise exception 'That person is not in this team.' using errcode = '22023';
    end if;
  end if;

  if p_changes ? 'stage_id' then
    select * into v_stage from public.deal_stages
     where id = nullif(p_changes ->> 'stage_id', '')::uuid and workspace_id = p_workspace;
    if v_stage.id is null then
      raise exception 'That stage is gone. Reload the page.' using errcode = '22023';
    end if;
    if v.stage_id is distinct from v_stage.id then
      v.stage_id := v_stage.id;
      v.stage_at := now();
      v.closed_at := case when v_stage.kind <> 'open' then now() end;
    end if;
  end if;

  v.updated_by := auth.uid();
  if p_deal is null then
    insert into public.deals (workspace_id, stage_id, card_id, title, value, assigned_to, created_by, updated_by, closed_at)
    values (v.workspace_id, v.stage_id, v.card_id, v.title, v.value, v.assigned_to, v.created_by, v.updated_by, v.closed_at)
    returning * into v;
  else
    update public.deals set
      stage_id = v.stage_id, stage_at = v.stage_at, closed_at = v.closed_at, card_id = v.card_id,
      title = v.title, value = v.value, assigned_to = v.assigned_to, updated_by = v.updated_by, updated_at = now()
    where id = p_deal
    returning * into v;
  end if;

  if v_stage.kind = 'won' and v.card_id is not null then
    update public.customer_cards set stage = 'customer', updated_by = auth.uid(), updated_at = now()
     where id = v.card_id and stage <> 'customer';
  end if;
  return v;
end $$;

-- Your own deal, or any deal for owners and admins.
create or replace function public.delete_deal(p_deal uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.deals d
   where d.id = p_deal
     and public.can_use_deal(d.workspace_id, d.card_id, d.assigned_to, d.created_by)
     and (d.created_by = auth.uid() or public.workspace_role(d.workspace_id) in ('owner', 'admin'));
  if not found then
    raise exception 'You can only delete deals you made.' using errcode = '42501';
  end if;
end $$;

-- ------------------------------------------------------------------- lists

-- Open deals, plus the ones won or lost since p_since, each with its person
-- and their latest chat. Runs as the person asking, so the read rules apply.
create or replace function public.deal_board(p_workspace uuid, p_since timestamptz default now() - interval '31 days')
returns table (
  id uuid, stage_id uuid, title text, value numeric, assigned_to uuid, created_by uuid,
  stage_at timestamptz, closed_at timestamptz, created_at timestamptz, card_id uuid,
  conversation_id uuid, channel_id uuid, platform text, person_name text, person_avatar text)
language sql stable security invoker set search_path = public as $$
  select d.id, d.stage_id, d.title, d.value, d.assigned_to, d.created_by,
         d.stage_at, d.closed_at, d.created_at, d.card_id,
         c.id, c.channel_id, c.platform::text, c.participant_name, c.participant_avatar
    from public.deals d
    left join public.customer_cards k on k.id = d.card_id
    left join lateral (
      select cv.id, cv.channel_id, cv.platform, cv.participant_name, cv.participant_avatar
        from public.conversations cv
       where cv.channel_id = k.channel_id and cv.customer_key = k.customer_key
       order by cv.last_message_at desc nulls last limit 1) c on true
   where d.workspace_id = p_workspace
     and (d.closed_at is null or d.closed_at >= p_since)
   order by d.stage_at desc, d.id
   limit 1000;
$$;

-- Everyone who wrote to a channel the caller can use: one row per person per
-- channel, newest first. p_due keeps people whose follow-up is due by then.
-- p_hide leaves out a network whose inbox is switched off in the app.
create or replace function public.crm_customers(
  p_workspace uuid, p_search text default null, p_stage text default null, p_tag text default null,
  p_due timestamptz default null, p_hide text default null, p_limit int default 50, p_offset int default 0)
returns table (
  conversation_id uuid, channel_id uuid, customer_key text, platform text, person_name text, person_avatar text,
  last_message_at timestamptz, card_id uuid, stage text, tags text[], follow_up_at timestamptz, assigned_to uuid,
  open_deals bigint, open_value numeric, won_value numeric, total bigint)
language sql stable security invoker set search_path = public as $$
  with people as (
    select distinct on (c.channel_id, c.customer_key)
           c.id, c.channel_id, c.customer_key, c.platform::text as platform, c.participant_name, c.participant_avatar, c.last_message_at
      from public.conversations c
     where c.workspace_id = p_workspace
       and (select public.crm_allowed(p_workspace))
       and (p_hide is null or c.platform::text <> p_hide)
     order by c.channel_id, c.customer_key, c.last_message_at desc nulls last
  ), hits as (
    select p.*, k.id as card_id, coalesce(k.stage, 'new') as stage, coalesce(k.tags, '{}') as tags, k.follow_up_at, k.assigned_to
      from people p
      left join public.customer_cards k on k.channel_id = p.channel_id and k.customer_key = p.customer_key
     where (p_stage is null or coalesce(k.stage, 'new') = p_stage)
       and (p_tag is null or p_tag = any (k.tags))
       and (p_due is null or k.follow_up_at <= p_due)
       and (coalesce(btrim(p_search), '') = ''
            or strpos(lower(coalesce(p.participant_name, '')), lower(btrim(p_search))) > 0
            or exists (select 1 from unnest(k.tags) t where strpos(lower(t), lower(btrim(p_search))) > 0))
  ), page as (
    select h.*, count(*) over () as total from hits h
     order by case when p_due is not null then h.follow_up_at end, h.last_message_at desc nulls last, h.id
     limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  )
  select g.id, g.channel_id, g.customer_key, g.platform, g.participant_name, g.participant_avatar,
         g.last_message_at, g.card_id, g.stage, g.tags, g.follow_up_at, g.assigned_to,
         coalesce(m.open_deals, 0), coalesce(m.open_value, 0), coalesce(m.won_value, 0), g.total
    from page g
    left join lateral (
      select count(*) filter (where s.kind = 'open') as open_deals,
             sum(d.value) filter (where s.kind = 'open') as open_value,
             sum(d.value) filter (where s.kind = 'won') as won_value
        from public.deals d join public.deal_stages s on s.id = d.stage_id
       where d.card_id = g.card_id) m on true
   order by case when p_due is not null then g.follow_up_at end, g.last_message_at desc nulls last, g.id;
$$;

-- Tags in use, most used first.
create or replace function public.crm_tags(p_workspace uuid)
returns table (tag text, uses bigint)
language sql stable security invoker set search_path = public as $$
  select t, count(*) from public.customer_cards k, unnest(k.tags) t
   where k.workspace_id = p_workspace
   group by t order by count(*) desc, t limit 100;
$$;

-- -------------------------------------------------------------------- tags

-- As p337, plus tags: the whole new list for the person.
create or replace function public.save_customer_card(p_conversation uuid, p_changes jsonb)
returns public.customer_cards
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v public.customer_cards;
  v_who uuid;
  v_tags text[];
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'object'
     or not (p_changes ?| array['stage', 'follow_up_at', 'assigned_to', 'tags']) then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;
  if p_changes ? 'stage'
     and coalesce(p_changes ->> 'stage', '') not in ('new', 'interested', 'customer', 'closed') then
    raise exception 'Unknown stage.' using errcode = '22023';
  end if;
  if p_changes ? 'tags' then
    if jsonb_typeof(p_changes -> 'tags') <> 'array' then
      raise exception 'Unknown tags.' using errcode = '22023';
    end if;
    -- "VIP" and "vip " are one tag; the first way of writing it stays.
    select coalesce(array_agg(x.t order by x.n), '{}') into v_tags from (
      select distinct on (lower(btrim(e))) btrim(e) as t, n
        from jsonb_array_elements_text(p_changes -> 'tags') with ordinality as a(e, n)
       where btrim(e) <> '' order by lower(btrim(e)), n) x;
    if cardinality(v_tags) > 10 or exists (select 1 from unnest(v_tags) t where char_length(t) > 24) then
      raise exception 'Up to 10 tags, each up to 24 characters.' using errcode = '22023';
    end if;
  end if;
  v_id := public.customer_card_for(p_conversation);
  select * into v from public.customer_cards where id = v_id for update;
  if p_changes ? 'assigned_to' then
    v_who := nullif(p_changes ->> 'assigned_to', '')::uuid;
    if v_who is not null and not public.member_can_use_channel(v_who, v.channel_id) then
      raise exception 'That person cannot use this channel.' using errcode = '22023';
    end if;
  end if;
  update public.customer_cards set
    stage = case when p_changes ? 'stage' then p_changes ->> 'stage' else stage end,
    follow_up_at = case when p_changes ? 'follow_up_at'
                        then nullif(p_changes ->> 'follow_up_at', '')::timestamptz else follow_up_at end,
    assigned_to = case when p_changes ? 'assigned_to' then v_who else assigned_to end,
    tags = case when p_changes ? 'tags' then v_tags else tags end,
    updated_by = auth.uid(),
    updated_at = now()
  where id = v_id
  returning * into v;
  return v;
end $$;

-- ---------------------------------------------------------------- clean-up

-- Someone leaves: their deals are nobody's until a teammate takes them.
create or replace function public.workspace_members_release_deals()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.deals set assigned_to = null
   where workspace_id = old.workspace_id and assigned_to = old.user_id;
  return null;
end $$;
drop trigger if exists workspace_members_release_deals on public.workspace_members;
create trigger workspace_members_release_deals
  after update of status on public.workspace_members
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function public.workspace_members_release_deals();
drop trigger if exists workspace_members_release_deals_del on public.workspace_members;
create trigger workspace_members_release_deals_del
  after delete on public.workspace_members
  for each row execute function public.workspace_members_release_deals();

-- ------------------------------------------------------------------ rights

revoke all on function
  public.can_use_deal(uuid, uuid, uuid, uuid), public.crm_check(uuid, boolean),
  public.open_crm(uuid, text), public.save_crm_settings(uuid, text, jsonb),
  public.save_deal(uuid, uuid, jsonb, uuid), public.delete_deal(uuid),
  public.deal_board(uuid, timestamptz),
  public.crm_customers(uuid, text, text, text, timestamptz, text, int, int),
  public.crm_tags(uuid), public.save_customer_card(uuid, jsonb),
  public.workspace_members_release_deals()
  from public, anon, authenticated;
grant execute on function
  public.can_use_deal(uuid, uuid, uuid, uuid),
  public.open_crm(uuid, text), public.save_crm_settings(uuid, text, jsonb),
  public.save_deal(uuid, uuid, jsonb, uuid), public.delete_deal(uuid),
  public.deal_board(uuid, timestamptz),
  public.crm_customers(uuid, text, text, text, timestamptz, text, int, int),
  public.crm_tags(uuid), public.save_customer_card(uuid, jsonb)
  to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.deals; exception when duplicate_object then null; end;
  end if;
end $$;

notify pgrst, 'reload schema';
