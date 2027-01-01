-- P374 · Leads: how close someone is to buying, saved groups, people added
-- from a list, and who agreed to get promotions (docs/whatsapp-power-plan.md,
-- block 1). Ultimate only, like the rest of the CRM. Run this before the new
-- web starts; the old web keeps working. Safe to run again.
--
-- A person from a list is a customer card without a chat. Its key is their
-- phone number, so their first WhatsApp message finds the card by itself.

/* --------------------------------- tables --------------------------------- */

alter table public.customer_cards
  -- 1-5 cold, 6-10 warm, 11-15 hot; the bars are the place inside the five.
  add column if not exists heat smallint check (heat between 1 and 15),
  add column if not exists heat_at timestamptz,
  -- From a list. In a chat the network's own name comes first.
  add column if not exists name text check (char_length(name) between 1 and 80),
  -- Promotions on WhatsApp. Nothing here means nobody asked them, which is a no.
  add column if not exists promo text check (promo in ('yes', 'no')),
  add column if not exists promo_how text,
  add column if not exists promo_at timestamptz,
  add column if not exists promo_by uuid references auth.users(id) on delete set null;

-- Who said no. Kept apart from the card, so deleting a chat or adding the same
-- list again never brings them back.
create table if not exists public.promo_stops (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  customer_key text not null,
  -- customer: they wrote it. team: someone here switched it off.
  said_by text not null check (said_by in ('customer', 'team')),
  at timestamptz not null default now(),
  primary key (workspace_id, customer_key)
);
alter table public.promo_stops enable row level security;
revoke all on public.promo_stops from public, anon, authenticated;
grant all on public.promo_stops to service_role;

-- A group is a saved filter, not a fixed list: people come and go by themselves.
create table if not exists public.crm_groups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  rules jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists crm_groups_name on public.crm_groups (workspace_id, lower(name));
alter table public.crm_groups enable row level security;
drop policy if exists crm_groups_read on public.crm_groups;
create policy crm_groups_read on public.crm_groups
  for select to authenticated using (public.is_workspace_member(workspace_id) and public.crm_allowed(workspace_id));
revoke all on public.crm_groups from public, anon, authenticated;
grant select on public.crm_groups to authenticated;
grant all on public.crm_groups to service_role;

-- The same rule as p337, asked once per query instead of once per card. With
-- a list of 50,000 people that is the difference between 0.3 and 2 seconds.
create or replace function public.my_crm_channel_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select c.id from public.connected_channels c
   where c.id in (select public.member_channel_ids(auth.uid())) and public.crm_allowed(c.workspace_id);
$$;
revoke all on function public.my_crm_channel_ids() from public, anon;
grant execute on function public.my_crm_channel_ids() to authenticated, service_role;
drop policy if exists customer_cards_read on public.customer_cards;
create policy customer_cards_read on public.customer_cards
  for select to authenticated using (channel_id in (select public.my_crm_channel_ids()));

/* ------------------------------ small helpers ----------------------------- */

create or replace function public.heat_band(p_heat integer)
returns text language sql immutable as $$
  select case when p_heat between 1 and 5 then 'cold' when p_heat between 6 and 10 then 'warm' when p_heat between 11 and 15 then 'hot' end;
$$;

-- Both lists, "VIP" and "vip " as one, 10 at most.
create or replace function public.crm_merge_tags(p_a text[], p_b text[])
returns text[] language sql immutable as $$
  select coalesce(array_agg(t order by n), '{}') from (
    select t, n from (
      select distinct on (lower(btrim(t))) btrim(t) as t, n
        from unnest(coalesce(p_a, '{}') || coalesce(p_b, '{}')) with ordinality as x(t, n)
       where btrim(t) <> '' order by lower(btrim(t)), n) u
     order by n limit 10) v;
$$;

-- The whole message, not a word in it. Keep the words in step with STOP_WORDS
-- in whatsappRules.ts; "unsubscribe" only counts here.
create or replace function public.is_stop_word(p_text text)
returns boolean language sql immutable as $$
  select char_length(p_text) <= 20
     and lower(btrim(p_text, E' .!\n\r\t')) = any (array['stop', 'berhenti', 'henti', 'parar', 'dừng', 'หยุด', 'unsubscribe']);
$$;

/* ------------------------------ card upkeep ------------------------------- */

create or replace function public.customer_cards_keep()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_stop public.promo_stops;
begin
  if tg_op = 'UPDATE' then
    -- Bought or closed: "how close to buying" is answered. It can be set again.
    if new.stage in ('customer', 'closed') and new.stage <> old.stage and new.heat is not distinct from old.heat then
      new.heat := null;
    end if;
    if new.customer_key <> old.customer_key then
      insert into public.promo_stops (workspace_id, customer_key, said_by, at)
      select workspace_id, new.customer_key, said_by, at from public.promo_stops
       where workspace_id = old.workspace_id and customer_key = old.customer_key
      on conflict do nothing;
    end if;
  end if;
  if tg_op = 'INSERT' or new.heat is distinct from old.heat then
    new.heat_at := case when new.heat is not null then now() end;
  end if;
  if new.promo is distinct from 'no' then
    select * into v_stop from public.promo_stops where workspace_id = new.workspace_id and customer_key = new.customer_key;
    if v_stop.at is not null then
      new.promo := 'no';
      new.promo_at := v_stop.at;
      new.promo_by := null;
      new.promo_how := case v_stop.said_by when 'customer' then 'They wrote stop' else 'Switched off by your team' end;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists customer_cards_keep on public.customer_cards;
create trigger customer_cards_keep before insert or update on public.customer_cards
  for each row execute function public.customer_cards_keep();

-- Two cards turn out to be one person. "No promotions" on either one stays.
create or replace function public.merge_cards(p_from uuid, p_to uuid)
returns void language plpgsql security definer set search_path = public as $$
declare f public.customer_cards;
begin
  select * into f from public.customer_cards where id = p_from;
  if f.id is null or p_from = p_to then return; end if;
  update public.customer_notes set card_id = p_to where card_id = p_from;
  update public.deals set card_id = p_to where card_id = p_from;
  insert into public.promo_stops (workspace_id, customer_key, said_by, at)
  select s.workspace_id, t.customer_key, s.said_by, s.at
    from public.promo_stops s, public.customer_cards t
   where t.id = p_to and s.workspace_id = f.workspace_id and s.customer_key = f.customer_key
  on conflict do nothing;
  update public.customer_cards t set
    stage = case when t.stage = 'new' then f.stage else t.stage end,
    heat = coalesce(t.heat, f.heat),
    tags = public.crm_merge_tags(t.tags, f.tags),
    name = coalesce(t.name, f.name),
    follow_up_at = coalesce(t.follow_up_at, f.follow_up_at),
    assigned_to = coalesce(t.assigned_to, f.assigned_to),
    promo = coalesce(t.promo, f.promo),
    promo_how = case when t.promo is null then f.promo_how else t.promo_how end,
    promo_at = case when t.promo is null then f.promo_at else t.promo_at end,
    promo_by = case when t.promo is null then f.promo_by else t.promo_by end
  where t.id = p_to;
end $$;

-- A chat whose person becomes known later keeps its card (p337). When that
-- person was already on a list, the two cards become one.
create or replace function public.conversations_move_card()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_old uuid;
  v_new uuid;
begin
  if exists (select 1 from public.conversations c where c.channel_id = old.channel_id and c.customer_key = old.customer_key) then
    return null;
  end if;
  select id into v_old from public.customer_cards where channel_id = old.channel_id and customer_key = old.customer_key;
  if v_old is null then return null; end if;
  select id into v_new from public.customer_cards where channel_id = new.channel_id and customer_key = new.customer_key;
  if v_new is null then
    update public.customer_cards set customer_key = new.customer_key where id = v_old;
  elsif v_new <> v_old then
    perform public.merge_cards(v_old, v_new);
    delete from public.customer_cards where id = v_old;
  end if;
  return null;
end $$;

/* ------------------------------- promotions ------------------------------- */

create or replace function public.promo_stop(p_workspace uuid, p_key text, p_by text, p_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.promo_stops (workspace_id, customer_key, said_by, at) values (p_workspace, p_key, p_by, p_at)
  on conflict (workspace_id, customer_key) do update set said_by = excluded.said_by, at = excluded.at
    where excluded.said_by = 'customer' or promo_stops.said_by = 'team';
  -- The same person on every number of this team. The trigger writes the rest.
  update public.customer_cards set promo = null where workspace_id = p_workspace and customer_key = p_key;
end $$;

-- "Stop" ends promotions, with or without automatic replies.
create or replace function public.messages_promo_stop()
returns trigger language plpgsql security definer set search_path = public as $$
declare c public.conversations;
begin
  begin
    select * into c from public.conversations where id = new.conversation_id;
    if c.platform = 'whatsapp' then
      insert into public.customer_cards (workspace_id, channel_id, customer_key) values (c.workspace_id, c.channel_id, c.customer_key)
      on conflict (channel_id, customer_key) do nothing;
      perform public.promo_stop(c.workspace_id, c.customer_key, 'customer', new.sent_at);
    end if;
  exception when others then
    raise warning 'promo stop failed for message %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists messages_promo_stop on public.messages;
create trigger messages_promo_stop after insert on public.messages
  for each row when (new.direction = 'in' and new.source is distinct from 'import' and public.is_stop_word(new.body))
  execute function public.messages_promo_stop();

/* ------------------------------ changing a card --------------------------- */

-- One card, only what changed: stage, follow_up_at, assigned_to, tags, heat,
-- name, promo ('yes' with promo_how, 'no', or null for "nobody asked").
create or replace function public.change_card(p_card uuid, p_changes jsonb)
returns public.customer_cards language plpgsql security definer set search_path = public as $$
declare
  v public.customer_cards;
  v_who uuid;
  v_tags text[];
  v_heat integer;
  v_name text;
  v_how text;
  v_stop public.promo_stops;
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'object'
     or not (p_changes ?| array['stage', 'follow_up_at', 'assigned_to', 'tags', 'heat', 'name', 'promo']) then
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
    select coalesce(array_agg(x.t order by x.n), '{}') into v_tags from (
      select distinct on (lower(btrim(e))) btrim(e) as t, n
        from jsonb_array_elements_text(p_changes -> 'tags') with ordinality as a(e, n)
       where btrim(e) <> '' order by lower(btrim(e)), n) x;
    if cardinality(v_tags) > 10 or exists (select 1 from unnest(v_tags) t where char_length(t) > 24) then
      raise exception 'Up to 10 tags, each up to 24 characters.' using errcode = '22023';
    end if;
  end if;
  if p_changes ? 'heat' and p_changes ->> 'heat' is not null then
    if p_changes ->> 'heat' !~ '^[0-9]{1,2}$' or (p_changes ->> 'heat')::integer not between 1 and 15 then
      raise exception 'Pick cold, warm or hot.' using errcode = '22023';
    end if;
    v_heat := (p_changes ->> 'heat')::integer;
  end if;
  if p_changes ? 'name' then
    v_name := nullif(btrim(regexp_replace(coalesce(p_changes ->> 'name', ''), '\s+', ' ', 'g')), '');
    if char_length(v_name) > 80 then
      raise exception 'A name can have up to 80 characters.' using errcode = '22023';
    end if;
  end if;

  select * into v from public.customer_cards where id = p_card for update;
  if p_changes ? 'assigned_to' then
    v_who := nullif(p_changes ->> 'assigned_to', '')::uuid;
    if v_who is not null and not public.member_can_use_channel(v_who, v.channel_id) then
      raise exception 'That person cannot use this channel.' using errcode = '22023';
    end if;
  end if;

  if p_changes ? 'promo' then
    if coalesce(p_changes ->> 'promo', 'ask') not in ('yes', 'no', 'ask') then
      raise exception 'Unknown answer.' using errcode = '22023';
    end if;
    if p_changes ->> 'promo' = 'no' then
      perform public.promo_stop(v.workspace_id, v.customer_key, 'team', now());
    else
      v_how := btrim(coalesce(p_changes ->> 'promo_how', ''));
      if p_changes ->> 'promo' = 'yes' and char_length(v_how) not between 1 and 120 then
        raise exception 'Say how they agreed.' using errcode = '22023';
      end if;
      select * into v_stop from public.promo_stops where workspace_id = v.workspace_id and customer_key = v.customer_key;
      if v_stop.said_by = 'customer' and not exists (
        select 1 from public.conversations c join public.messages m on m.conversation_id = c.id
         where c.workspace_id = v.workspace_id and c.platform = 'whatsapp' and c.customer_key = v.customer_key
           and m.direction = 'in' and m.source is distinct from 'import' and m.sent_at > v_stop.at and not public.is_stop_word(m.body)) then
        raise exception 'They asked you to stop. You can change this after they write to you again.' using errcode = '22023';
      end if;
      delete from public.promo_stops where workspace_id = v.workspace_id and customer_key = v.customer_key;
      update public.customer_cards set
        promo = nullif(p_changes ->> 'promo', 'ask'), promo_how = nullif(v_how, ''), promo_at = now(), promo_by = auth.uid()
       where id = p_card;
    end if;
  end if;

  update public.customer_cards set
    stage = case when p_changes ? 'stage' then p_changes ->> 'stage' else stage end,
    follow_up_at = case when p_changes ? 'follow_up_at'
                        then nullif(p_changes ->> 'follow_up_at', '')::timestamptz else follow_up_at end,
    assigned_to = case when p_changes ? 'assigned_to' then v_who else assigned_to end,
    tags = case when p_changes ? 'tags' then v_tags else tags end,
    heat = case when p_changes ? 'heat' then v_heat else heat end,
    name = case when p_changes ? 'name' then v_name else name end,
    updated_by = auth.uid(),
    updated_at = now()
  where id = p_card
  returning * into v;
  return v;
end $$;

create or replace function public.save_customer_card(p_conversation uuid, p_changes jsonb)
returns public.customer_cards language sql security definer set search_path = public as $$
  select public.change_card(public.customer_card_for(p_conversation), p_changes);
$$;

-- May the caller use this card? The same rules as for reading it.
create or replace function public.card_check(p_card uuid)
returns public.customer_cards language plpgsql stable security definer set search_path = public as $$
declare v public.customer_cards;
begin
  select * into v from public.customer_cards where id = p_card;
  if v.id is null or not public.can_use_channel(v.channel_id) or not public.crm_allowed(v.workspace_id) then
    raise exception 'You do not have access to this customer.' using errcode = '42501';
  end if;
  return v;
end $$;

-- For people without a chat.
create or replace function public.save_card(p_card uuid, p_changes jsonb)
returns public.customer_cards language plpgsql security definer set search_path = public as $$
begin
  perform public.card_check(p_card);
  return public.change_card(p_card, p_changes);
end $$;

create or replace function public.add_card_note(p_card uuid, p_body text)
returns public.customer_notes language plpgsql security definer set search_path = public as $$
declare
  v public.customer_notes;
  v_body text := btrim(coalesce(p_body, ''), E' \n\r\t');
begin
  perform public.card_check(p_card);
  if v_body = '' or char_length(v_body) > 2000 then
    raise exception 'Write a note of up to 2000 characters.' using errcode = '22023';
  end if;
  insert into public.customer_notes (card_id, author_id, body) values (p_card, auth.uid(), v_body) returning * into v;
  return v;
end $$;

-- save_deal for someone who has no chat yet.
create or replace function public.save_card_deal(p_workspace uuid, p_deal uuid, p_changes jsonb, p_card uuid)
returns public.deals language plpgsql security definer set search_path = public as $$
declare
  v public.deals;
  v_card public.customer_cards := public.card_check(p_card);
begin
  if v_card.workspace_id <> p_workspace then
    raise exception 'You do not have access to this customer.' using errcode = '42501';
  end if;
  v := public.save_deal(p_workspace, p_deal, p_changes, null);
  if v.assigned_to is not null and not public.member_can_use_channel(v.assigned_to, v_card.channel_id) then
    raise exception 'That person cannot use this channel.' using errcode = '22023';
  end if;
  update public.deals set card_id = p_card where id = v.id returning * into v;
  if exists (select 1 from public.deal_stages s where s.id = v.stage_id and s.kind = 'won') then
    update public.customer_cards set stage = 'customer', updated_by = auth.uid(), updated_at = now()
     where id = p_card and stage <> 'customer';
  end if;
  return v;
end $$;

/* --------------------------------- lists ---------------------------------- */

-- Everyone who fits the rules, one row per person per channel. Runs as the
-- person asking, so the read rules apply. An empty rule means "any":
--   search   name, tag or phone number      stage, heat, tags   any of these
--   heat     cold, warm, hot, none          promo   yes, no, ask
--   chat     week, month (wrote since), quiet (30 days without a word), never
--   channel  one channel                    due     follow-up by this time
create or replace function public.crm_matches(p_workspace uuid, p_rules jsonb, p_hide text default null)
returns table (
  conversation_id uuid, channel_id uuid, customer_key text, platform text, person_name text, person_avatar text,
  phone text, last_message_at timestamptz, last_in_at timestamptz, card_id uuid, stage text, tags text[],
  follow_up_at timestamptz, assigned_to uuid, heat smallint, promo text)
language sql stable security invoker set search_path = public as $$
  with rules as (
    select nullif(lower(btrim(p_rules ->> 'search')), '') as search,
           -- "012-345 6789" finds 60123456789.
           nullif(ltrim(regexp_replace(coalesce(p_rules ->> 'search', ''), '[^0-9]', '', 'g'), '0'), '') as digits,
           case when jsonb_array_length(coalesce(p_rules -> 'stage', '[]')) > 0 then array(select jsonb_array_elements_text(p_rules -> 'stage')) end as stage,
           case when jsonb_array_length(coalesce(p_rules -> 'heat', '[]')) > 0 then array(select jsonb_array_elements_text(p_rules -> 'heat')) end as heat,
           case when jsonb_array_length(coalesce(p_rules -> 'tags', '[]')) > 0 then array(select lower(jsonb_array_elements_text(p_rules -> 'tags'))) end as tags,
           p_rules ->> 'promo' as promo, p_rules ->> 'chat' as chat,
           (p_rules ->> 'channel')::uuid as channel, (p_rules ->> 'due')::timestamptz as due
  ), chats as (
    select distinct on (c.channel_id, c.customer_key)
           c.id, c.channel_id, c.customer_key, c.platform::text as platform, c.participant_name, c.participant_avatar, c.last_message_at, c.last_in_at
      from public.conversations c
     where c.workspace_id = p_workspace
     order by c.channel_id, c.customer_key, c.last_message_at desc nulls last
  ), cards as (
    select k.* from public.customer_cards k where k.workspace_id = p_workspace
  ), people as (
    select c.id, coalesce(c.channel_id, k.channel_id) as channel_id, coalesce(c.customer_key, k.customer_key) as customer_key,
           coalesce(c.platform, (select h.provider::text from public.connected_channels h where h.id = k.channel_id)) as platform,
           c.participant_name, c.participant_avatar, c.last_message_at, c.last_in_at,
           k.id as card_id, k.name, coalesce(k.stage, 'new') as stage, coalesce(k.tags, '{}') as tags, k.follow_up_at, k.assigned_to, k.heat, k.promo
      from chats c full join cards k on k.channel_id = c.channel_id and k.customer_key = c.customer_key
  ), named as (
    select p.*, case when p.platform = 'whatsapp' and p.customer_key ~ '^[0-9]{5,20}$' then p.customer_key end as phone from people p
  )
  select n.id, n.channel_id, n.customer_key, n.platform, coalesce(n.participant_name, n.name, '+' || n.phone), n.participant_avatar,
         n.phone, n.last_message_at, n.last_in_at, n.card_id, n.stage, n.tags, n.follow_up_at, n.assigned_to, n.heat, n.promo
    from named n, rules r
   where (select public.crm_allowed(p_workspace))
     and (p_hide is null or n.platform is distinct from p_hide)
     and (r.channel is null or n.channel_id = r.channel)
     and (r.stage is null or n.stage = any (r.stage))
     and (r.heat is null or coalesce(public.heat_band(n.heat), 'none') = any (r.heat))
     and (r.tags is null or exists (select 1 from unnest(n.tags) t where lower(t) = any (r.tags)))
     and (r.promo is null or (n.platform = 'whatsapp' and coalesce(n.promo, 'ask') = r.promo))
     and (r.due is null or n.follow_up_at <= r.due)
     and case r.chat
           when 'week' then n.last_in_at >= now() - interval '7 days'
           when 'month' then n.last_in_at >= now() - interval '30 days'
           when 'quiet' then n.id is not null and coalesce(n.last_in_at, '-infinity') < now() - interval '30 days'
           when 'never' then n.id is null
           else true end
     and (r.search is null
          or strpos(lower(coalesce(n.participant_name, '')), r.search) > 0
          or strpos(lower(coalesce(n.name, '')), r.search) > 0
          or exists (select 1 from unnest(n.tags) t where strpos(lower(t), r.search) > 0)
          or (char_length(r.digits) >= 4 and strpos(n.phone, r.digits) > 0));
$$;

-- One page of them with their deals. promo: how many of all of them may get
-- promotions. p_sort: recent, heat (hottest first), due (earliest first).
-- (crm_customers from p360 stays for a web that is still open.)
create or replace function public.crm_people(
  p_workspace uuid, p_rules jsonb default '{}', p_sort text default 'recent', p_hide text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language sql stable security invoker set search_path = public as $$
  with hits as materialized (
    select * from public.crm_matches(p_workspace, p_rules, p_hide)
  ), page as (
    select h.*, row_number() over (
             order by case when p_sort = 'heat' then h.heat end desc nulls last, case when p_sort = 'due' then h.follow_up_at end,
                      h.last_message_at desc nulls last, lower(h.person_name), h.channel_id, h.customer_key) as n
      from hits h order by n limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'promo', (select count(*) from hits where promo = 'yes'),
    'rows', coalesce((
      select jsonb_agg((to_jsonb(g) - 'n') || jsonb_build_object(
               'open_deals', coalesce(m.open_deals, 0), 'open_value', coalesce(m.open_value, 0), 'won_value', coalesce(m.won_value, 0)) order by g.n)
        from page g
        left join lateral (
          select count(*) filter (where s.kind = 'open') as open_deals,
                 sum(d.value) filter (where s.kind = 'open') as open_value,
                 sum(d.value) filter (where s.kind = 'won') as won_value
            from public.deals d join public.deal_stages s on s.id = d.stage_id
           where d.card_id = g.card_id) m on true), '[]'));
$$;

-- As p360, plus how warm they are, and people without a chat.
drop function if exists public.deal_board(uuid, timestamptz);
create function public.deal_board(p_workspace uuid, p_since timestamptz default now() - interval '31 days')
returns table (
  id uuid, stage_id uuid, title text, value numeric, assigned_to uuid, created_by uuid,
  stage_at timestamptz, closed_at timestamptz, created_at timestamptz, card_id uuid,
  conversation_id uuid, channel_id uuid, platform text, person_name text, person_avatar text, heat smallint)
language sql stable security invoker set search_path = public as $$
  select d.id, d.stage_id, d.title, d.value, d.assigned_to, d.created_by,
         d.stage_at, d.closed_at, d.created_at, d.card_id,
         c.id, k.channel_id, coalesce(c.platform::text, h.provider::text),
         coalesce(c.participant_name, k.name, case when k.customer_key ~ '^[0-9]{5,20}$' and h.provider::text = 'whatsapp' then '+' || k.customer_key end),
         c.participant_avatar, k.heat
    from public.deals d
    left join public.customer_cards k on k.id = d.card_id
    left join public.connected_channels h on h.id = k.channel_id
    left join lateral (
      select cv.id, cv.platform, cv.participant_name, cv.participant_avatar
        from public.conversations cv
       where cv.channel_id = k.channel_id and cv.customer_key = k.customer_key
       order by cv.last_message_at desc nulls last limit 1) c on true
   where d.workspace_id = p_workspace
     and (d.closed_at is null or d.closed_at >= p_since)
   order by d.stage_at desc, d.id
   limit 1000;
$$;

-- As p337, plus how warm they are (cold, warm, hot).
drop function if exists public.inbox_conversations(uuid, text, text, uuid);
create or replace function public.inbox_conversations(
  p_workspace uuid, p_view text default 'all', p_stage text default null, p_channel uuid default null, p_heat text default null)
returns setof public.conversations
language sql stable security invoker set search_path = public as $$
  select c.*
    from public.conversations c
    left join public.customer_cards k
      on k.channel_id = c.channel_id and k.customer_key = c.customer_key
   where c.workspace_id = p_workspace
     and (select public.crm_allowed(p_workspace))
     and (p_channel is null or c.channel_id = p_channel)
     and (p_stage is null or coalesce(k.stage, 'new') = p_stage)
     and (p_heat is null or public.heat_band(k.heat) = p_heat)
     and case p_view
           when 'waiting' then c.waiting_since is not null and c.last_in_at > now() - interval '7 days'
           when 'follow_up' then k.follow_up_at is not null
           when 'mine' then k.assigned_to = auth.uid()
           else true
         end
   order by
     case when p_view = 'waiting'
          then coalesce(public.reply_closes_at(c.platform, c.last_in_at) < now(), false) end,
     case when p_view = 'waiting' then c.waiting_since when p_view = 'follow_up' then k.follow_up_at end,
     c.last_message_at desc nulls last
   limit 100;
$$;

-- As p337, but a follow-up with someone who has no chat is not in this list.
create or replace function public.inbox_counts(p_workspace uuid)
returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'waiting', (
      select count(*) from public.conversations c
       where c.workspace_id = p_workspace and c.waiting_since is not null
         and (select public.crm_allowed(p_workspace))
         and c.last_in_at > now() - interval '7 days'
         and coalesce(public.reply_closes_at(c.platform, c.last_in_at) > now(), true)),
    'follow_up', (
      select count(*) from public.customer_cards k
       where k.workspace_id = p_workspace and k.follow_up_at <= now()
         and exists (select 1 from public.conversations c where c.channel_id = k.channel_id and c.customer_key = k.customer_key)));
$$;

/* --------------------------------- groups --------------------------------- */

create or replace function public.save_crm_group(p_workspace uuid, p_group uuid, p_name text, p_rules jsonb)
returns public.crm_groups language plpgsql security definer set search_path = public as $$
declare
  v public.crm_groups;
  v_name text := btrim(coalesce(p_name, ''));
  v_rules jsonb;
  v_key text;
begin
  perform public.crm_check(p_workspace);
  if char_length(v_name) not between 1 and 40 then
    raise exception 'Give the group a name of up to 40 characters.' using errcode = '22023';
  end if;
  if p_rules is null or jsonb_typeof(p_rules) <> 'object' then
    raise exception 'Pick at least one filter.' using errcode = '22023';
  end if;
  foreach v_key in array array['stage', 'heat', 'tags'] loop
    if p_rules ? v_key and jsonb_typeof(p_rules -> v_key) <> 'array' then
      raise exception 'Unknown filter.' using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'stage', '[]')) x where x not in ('new', 'interested', 'customer', 'closed'))
     or exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'heat', '[]')) x where x not in ('cold', 'warm', 'hot', 'none'))
     or (select count(*) from jsonb_array_elements_text(coalesce(p_rules -> 'tags', '[]')) x) > 20
     or exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'tags', '[]')) x where char_length(x) not between 1 and 24)
     or coalesce(p_rules ->> 'promo', 'yes') not in ('yes', 'no', 'ask')
     or coalesce(p_rules ->> 'chat', 'week') not in ('week', 'month', 'quiet', 'never')
     or (p_rules ->> 'channel' is not null and not exists (
           select 1 from public.connected_channels c where c.workspace_id = p_workspace and c.id::text = p_rules ->> 'channel')) then
    raise exception 'Unknown filter.' using errcode = '22023';
  end if;
  -- Only what we know, and nothing empty. A search is not part of a group.
  select coalesce(jsonb_object_agg(key, value), '{}') into v_rules from jsonb_each(p_rules)
   where key in ('stage', 'heat', 'tags', 'promo', 'chat', 'channel') and value not in ('null', '[]', '""');
  if v_rules = '{}' then
    raise exception 'Pick at least one filter.' using errcode = '22023';
  end if;
  if exists (select 1 from public.crm_groups g where g.workspace_id = p_workspace and lower(g.name) = lower(v_name) and g.id is distinct from p_group) then
    raise exception 'You already have a group with this name.' using errcode = '22023';
  end if;
  if p_group is null then
    if (select count(*) from public.crm_groups where workspace_id = p_workspace) >= 50 then
      raise exception 'You can save up to 50 groups.' using errcode = '22023';
    end if;
    insert into public.crm_groups (workspace_id, name, rules, created_by) values (p_workspace, v_name, v_rules, auth.uid()) returning * into v;
  else
    update public.crm_groups set name = v_name, rules = v_rules where id = p_group and workspace_id = p_workspace returning * into v;
    if v.id is null then
      raise exception 'That group is gone. Reload the page.' using errcode = '22023';
    end if;
  end if;
  return v;
end $$;

create or replace function public.delete_crm_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_ws uuid := (select workspace_id from public.crm_groups where id = p_group);
begin
  if v_ws is null then return; end if;
  perform public.crm_check(v_ws);
  delete from public.crm_groups where id = p_group;
end $$;

/* ----------------------------- people from a list ------------------------- */

-- p_people: [{"phone": "60123456789", "name": "Siti"}], up to 1000 a call.
-- Someone already here keeps their name and answers; tags are added. p_how set
-- means these people agreed to promotions, and how. It never turns a no around.
create or replace function public.crm_import(p_channel uuid, p_people jsonb, p_tags text[] default '{}', p_how text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ch public.connected_channels;
  v_tags text[] := public.crm_merge_tags(p_tags, '{}');
  v_how text := nullif(btrim(coalesce(p_how, '')), '');
  v_out jsonb;
begin
  select * into ch from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if ch.id is null then
    raise exception 'Pick one of your WhatsApp numbers.' using errcode = '22023';
  end if;
  perform public.crm_check(ch.workspace_id, true);
  if p_people is null or jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) not between 1 and 1000 then
    raise exception 'Add between 1 and 1000 people at a time.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_tags) t where char_length(t) > 24) then
    raise exception 'A tag can have up to 24 characters.' using errcode = '22023';
  end if;
  if char_length(v_how) > 120 then
    raise exception 'Say in up to 120 characters how they agreed.' using errcode = '22023';
  end if;
  if (select count(*) from public.customer_cards where workspace_id = ch.workspace_id) + jsonb_array_length(p_people) > 50000 then
    raise exception 'You can keep up to 50,000 customers.' using errcode = '22023';
  end if;

  with rows as (
    select distinct on (e ->> 'phone') e ->> 'phone' as phone,
           nullif(btrim(left(btrim(regexp_replace(coalesce(e ->> 'name', ''), '[[:space:][:cntrl:]]+', ' ', 'g')), 80)), '') as name
      from jsonb_array_elements(p_people) with ordinality as x(e, n)
     where e ->> 'phone' ~ '^[1-9][0-9]{7,14}$'
     order by e ->> 'phone', n
  ), saved as (
    insert into public.customer_cards as k (workspace_id, channel_id, customer_key, name, tags, promo, promo_how, promo_at, promo_by, updated_by)
    select ch.workspace_id, ch.id, r.phone, r.name, v_tags,
           case when v_how is not null then 'yes' end, v_how, case when v_how is not null then now() end, case when v_how is not null then auth.uid() end, auth.uid()
      from rows r
    on conflict (channel_id, customer_key) do update set
      name = coalesce(k.name, excluded.name),
      tags = public.crm_merge_tags(k.tags, excluded.tags),
      promo = coalesce(k.promo, excluded.promo),
      promo_how = case when k.promo is null then excluded.promo_how else k.promo_how end,
      promo_at = case when k.promo is null then excluded.promo_at else k.promo_at end,
      promo_by = case when k.promo is null then excluded.promo_by else k.promo_by end,
      updated_by = auth.uid(), updated_at = now()
    returning (xmax = 0) as added, promo, customer_key, name
  ), names as (
    -- Their first message then shows this name, not only their number.
    insert into public.whatsapp_ids (channel_id, wa_id, contact_name)
    select ch.id, customer_key, name from saved where name is not null
    on conflict (channel_id, wa_id) do nothing returning 1
  )
  select jsonb_build_object(
    'added', count(*) filter (where added), 'updated', count(*) filter (where not added),
    'stopped', count(*) filter (where v_how is not null and promo = 'no'), 'names', (select count(*) from names))
    into v_out from saved;
  return v_out;
end $$;

-- Takes people off again who fit the rules, never wrote and have no deal. The
-- way back from a wrong list. Whoever said stop stays on that list.
create or replace function public.crm_remove_people(p_workspace uuid, p_rules jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  perform public.crm_check(p_workspace, true);
  -- crm_matches runs as this function here. Owners and admins see everyone anyway.
  with gone as (
    delete from public.customer_cards k
     using public.crm_matches(p_workspace, coalesce(p_rules, '{}') || '{"chat": "never"}') m
     where k.id = m.card_id and k.workspace_id = p_workspace
       and not exists (select 1 from public.deals d where d.card_id = k.id)
    returning k.channel_id, k.customer_key, k.name
  ), names as (
    delete from public.whatsapp_ids w using gone g
     where w.channel_id = g.channel_id and w.wa_id = g.customer_key and w.conversation_id is null and w.contact_name = g.name
  )
  select count(*) into v_n from gone;
  return v_n;
end $$;

create or replace function public.remove_card(p_card uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v public.customer_cards := public.card_check(p_card);
begin
  if exists (select 1 from public.conversations c where c.channel_id = v.channel_id and c.customer_key = v.customer_key) then
    raise exception 'This person has a chat with you, so they stay in the list.' using errcode = '22023';
  end if;
  delete from public.whatsapp_ids where channel_id = v.channel_id and wa_id = v.customer_key and conversation_id is null and contact_name = v.name;
  delete from public.customer_cards where id = p_card;
end $$;

/* ------------------------------- merged chats ----------------------------- */

-- As p372, but the whole card moves, not only its notes and deals.
create or replace function public.whatsapp_conversation(
  p_channel uuid, p_ids text[], p_phone text, p_user text, p_name text, p_make boolean
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_ids text[];
  v_convs uuid[];
  v_id uuid;
  v_other uuid;
  v_ws uuid;
  v_name text;
  v_who text;
  v_card uuid;
  v_dup uuid;
begin
  select array_agg(distinct i) into v_ids from unnest(p_ids || array[p_phone, p_user]) i where coalesce(i, '') <> '';
  if v_ids is null then return null; end if;

  -- The chat that already has a customer card wins, then the oldest one.
  select array_agg(t.id order by t.has_card desc, t.synced_at, t.id) into v_convs from (
    select c.id, c.synced_at, exists (
             select 1 from public.customer_cards k where k.channel_id = c.channel_id and k.customer_key = c.customer_key) as has_card
      from public.conversations c
     where c.id in (select conversation_id from public.whatsapp_ids where channel_id = p_channel and wa_id = any(v_ids))
  ) t;
  v_id := v_convs[1];

  if v_id is null then
    if not p_make then return null; end if;
    select workspace_id into v_ws from public.connected_channels where id = p_channel;
    v_who := coalesce(nullif(p_phone, ''), nullif(p_user, ''), v_ids[1]);
    insert into public.conversations (workspace_id, channel_id, platform, external_id, participant_external_id, unread_count)
    values (v_ws, p_channel, 'whatsapp', p_channel::text || ':' || coalesce(nullif(p_user, ''), v_who), v_who, 0)
    on conflict (workspace_id, platform, external_id) do update set channel_id = excluded.channel_id
    returning id into v_id;
  end if;

  -- Two chats turned out to be one person: keep the first, move the rest in.
  if cardinality(v_convs) > 1 then
    foreach v_other in array v_convs[2:] loop
      select k.id into v_dup from public.conversations c join public.customer_cards k
        on k.channel_id = c.channel_id and k.customer_key = c.customer_key where c.id = v_other;
      select k.id into v_card from public.conversations c join public.customer_cards k
        on k.channel_id = c.channel_id and k.customer_key = c.customer_key where c.id = v_id;
      if v_dup is not null and v_card is not null and v_dup <> v_card then
        perform public.merge_cards(v_dup, v_card);
      end if;
      delete from public.messages m where m.conversation_id = v_other and m.external_id is not null
        and exists (select 1 from public.messages x where x.conversation_id = v_id and x.external_id = m.external_id);
      update public.messages set conversation_id = v_id where conversation_id = v_other;
      update public.whatsapp_ids set conversation_id = v_id where conversation_id = v_other;
      update public.conversations a
         set unread_count = least(a.unread_count + b.unread_count, 200),
             last_message_at = greatest(a.last_message_at, b.last_message_at),
             handled_at = greatest(a.handled_at, b.handled_at)
        from public.conversations b where a.id = v_id and b.id = v_other;
      insert into public.whatsapp_auto_chats (conversation_id, stopped, at, resumed_at)
      select v_id, x.stopped, x.at, x.resumed_at from public.whatsapp_auto_chats x where x.conversation_id = v_other
      on conflict (conversation_id) do update set stopped = coalesce(whatsapp_auto_chats.stopped, excluded.stopped);
      update public.whatsapp_auto_log set conversation_id = v_id where conversation_id = v_other;
      delete from public.conversations where id = v_other;
      perform public.refresh_conversation_reply_state(array[v_id]);
    end loop;
  end if;

  insert into public.whatsapp_ids (channel_id, wa_id, conversation_id)
  select p_channel, i, v_id from unnest(v_ids) i
  on conflict (channel_id, wa_id) do update
    set conversation_id = excluded.conversation_id, seen_at = now()
    where whatsapp_ids.conversation_id is distinct from excluded.conversation_id
       or whatsapp_ids.seen_at < now() - interval '1 day';

  -- The name saved on the business's own phone comes first.
  select coalesce(
    (select contact_name from public.whatsapp_ids where conversation_id = v_id and contact_name is not null order by seen_at desc limit 1),
    nullif(btrim(p_name), ''),
    c.participant_name,
    case when public.whatsapp_is_phone(p_phone) then '+' || p_phone end,
    'WhatsApp user')
    into v_name from public.conversations c where c.id = v_id;
  update public.conversations
     set participant_name = v_name,
         participant_external_id = case when public.whatsapp_is_phone(p_phone) then p_phone else participant_external_id end
   where id = v_id
     and (participant_name is distinct from v_name
          or (public.whatsapp_is_phone(p_phone) and participant_external_id is distinct from p_phone));
  return v_id;
end $$;


/* ---------------------------------- rights -------------------------------- */

revoke all on function
  public.heat_band(integer), public.crm_merge_tags(text[], text[]), public.is_stop_word(text), public.customer_cards_keep(),
  public.merge_cards(uuid, uuid), public.conversations_move_card(), public.promo_stop(uuid, text, text, timestamptz),
  public.messages_promo_stop(), public.change_card(uuid, jsonb), public.card_check(uuid), public.save_customer_card(uuid, jsonb),
  public.save_card(uuid, jsonb), public.add_card_note(uuid, text), public.save_card_deal(uuid, uuid, jsonb, uuid),
  public.crm_matches(uuid, jsonb, text), public.crm_people(uuid, jsonb, text, text, int, int), public.deal_board(uuid, timestamptz),
  public.inbox_conversations(uuid, text, text, uuid, text), public.inbox_counts(uuid),
  public.save_crm_group(uuid, uuid, text, jsonb), public.delete_crm_group(uuid),
  public.crm_import(uuid, jsonb, text[], text), public.crm_remove_people(uuid, jsonb), public.remove_card(uuid),
  public.whatsapp_conversation(uuid, text[], text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function
  public.heat_band(integer), public.save_customer_card(uuid, jsonb),
  public.save_card(uuid, jsonb), public.add_card_note(uuid, text), public.save_card_deal(uuid, uuid, jsonb, uuid),
  public.crm_matches(uuid, jsonb, text), public.crm_people(uuid, jsonb, text, text, int, int), public.deal_board(uuid, timestamptz),
  public.inbox_conversations(uuid, text, text, uuid, text), public.inbox_counts(uuid),
  public.save_crm_group(uuid, uuid, text, jsonb), public.delete_crm_group(uuid),
  public.crm_import(uuid, jsonb, text[], text), public.crm_remove_people(uuid, jsonb), public.remove_card(uuid)
  to authenticated, service_role;
-- messages_promo_stop's WHEN runs as whoever adds the message.
grant execute on function public.is_stop_word(text) to authenticated, service_role;
grant execute on function public.whatsapp_conversation(uuid, text[], text, text, text, boolean) to service_role;

notify pgrst, 'reload schema';
