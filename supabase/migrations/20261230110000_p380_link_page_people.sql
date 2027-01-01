-- p380: people from the link page in the CRM.
--
-- Someone who fills in a form on a link page becomes a lead, someone who buys
-- there a customer with a paid sale. Ultimate only, like the CRM. Teams that
-- get the CRM later find their older answers and orders in it too.
--
-- A card belonged to a person on a channel. A link page is no channel, so a
-- card can now have none (channel_id null). The people who may use every
-- channel see those. Once we know their number and the team has WhatsApp, the
-- card moves to that number, or into the card they already have there.
--
-- Form words come from strangers: they fill in what we do not know yet and
-- never change a name, a stage or a "no promotions" that is already there.
--
-- Safe to run twice. Apply before the web app of the same release; the web
-- app from before keeps working.

alter table public.customer_cards alter column channel_id drop not null;
alter table public.customer_cards add column if not exists email text;
-- Digits only, and only while there is no WhatsApp card to put it on.
alter table public.customer_cards add column if not exists phone text;
-- The last time they filled in a form or bought on the link page.
alter table public.customer_cards add column if not exists link_at timestamptz;
-- Where we met them first. Null: a chat or a list.
alter table public.customer_cards add column if not exists source text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'customer_cards_link_check') then
    alter table public.customer_cards add constraint customer_cards_link_check
      check (char_length(email) <= 320 and phone ~ '^[1-9][0-9]{7,14}$' and source = 'link');
  end if;
end $$;
create index if not exists customer_cards_email on public.customer_cards (workspace_id, email) where email is not null;
create index if not exists customer_cards_no_channel on public.customer_cards (workspace_id, phone) where channel_id is null;

alter table public.link_form_responses add column if not exists card_id uuid references public.customer_cards(id) on delete set null;
alter table public.link_form_responses add column if not exists crm_done boolean not null default false;
create index if not exists link_form_responses_card on public.link_form_responses (card_id) where card_id is not null;
create index if not exists link_form_responses_todo on public.link_form_responses (workspace_id, created_at desc) where not crm_done;

alter table public.link_orders add column if not exists crm_done boolean not null default false;
alter table public.link_orders add column if not exists refunded_amount integer not null default 0;
create index if not exists link_orders_todo on public.link_orders (workspace_id, created_at desc) where not crm_done;

-- A sale from the link page keeps what was really paid. Its value, which the
-- totals add up, is 0 when that was another currency than the CRM's.
alter table public.deals add column if not exists order_id uuid references public.link_orders(id) on delete set null;
alter table public.deals add column if not exists amount numeric(14,2);
alter table public.deals add column if not exists currency text;
create unique index if not exists deals_order on public.deals (order_id) where order_id is not null;

create or replace function public.member_can_use_card(p_user uuid, p_workspace uuid, p_channel uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case when p_channel is not null then public.member_can_use_channel(p_user, p_channel)
    else exists (select 1 from public.workspace_members m
                  where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active'
                    and (m.role in ('owner', 'admin') or m.all_channels)) end;
$$;
revoke all on function public.member_can_use_card(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.member_can_use_card(uuid, uuid, uuid) to service_role;

create or replace function public.my_crm_link_workspaces()
returns setof uuid language sql stable security definer set search_path = public as $$
  select m.workspace_id from public.workspace_members m
   where m.user_id = auth.uid() and m.status = 'active' and (m.role in ('owner', 'admin') or m.all_channels)
     and public.crm_allowed(m.workspace_id);
$$;
revoke all on function public.my_crm_link_workspaces() from public, anon;
grant execute on function public.my_crm_link_workspaces() to authenticated, service_role;

drop policy if exists customer_cards_read on public.customer_cards;
create policy customer_cards_read on public.customer_cards for select to authenticated
  using (channel_id in (select public.my_crm_channel_ids())
         or (channel_id is null and workspace_id in (select public.my_crm_link_workspaces())));

-- ------------------------------------------------------- who may see whom --

create or replace function public.can_use_deal(p_workspace uuid, p_card uuid, p_assigned uuid, p_created uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  select public.crm_allowed(p_workspace) and case
    when p_card is not null then
      coalesce((select public.member_can_use_card(auth.uid(), k.workspace_id, k.channel_id) from public.customer_cards k where k.id = p_card), false)
    else exists (
      select 1 from public.workspace_members m
       where m.workspace_id = p_workspace and m.user_id = auth.uid() and m.status = 'active'
         and (m.role in ('owner', 'admin') or m.all_channels or auth.uid() in (p_assigned, p_created)))
  end;
$$;

create or replace function public.card_check(p_card uuid)
 RETURNS customer_cards
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare v public.customer_cards;
begin
  select * into v from public.customer_cards where id = p_card;
  if v.id is null or not public.member_can_use_card(auth.uid(), v.workspace_id, v.channel_id) or not public.crm_allowed(v.workspace_id) then
    raise exception 'You do not have access to this customer.' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function public.change_card(p_card uuid, p_changes jsonb)
 RETURNS customer_cards
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
     and coalesce(p_changes ->> 'stage', '') not in ('new', 'contacted', 'interested', 'customer', 'closed') then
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
    if v_who is not null and not public.member_can_use_card(v_who, v.workspace_id, v.channel_id) then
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

create or replace function public.delete_customer_note(p_note uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
begin
  delete from public.customer_notes n
   using public.customer_cards c
   where n.id = p_note and c.id = n.card_id
     and public.member_can_use_card(auth.uid(), c.workspace_id, c.channel_id)
     and (n.author_id = auth.uid()
          or public.workspace_role(c.workspace_id) in ('owner', 'admin'));
  if not found then
    raise exception 'You can only delete your own notes.' using errcode = '42501';
  end if;
end $$;

create or replace function public.save_card_deal(p_workspace uuid, p_deal uuid, p_changes jsonb, p_card uuid)
 RETURNS deals
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v public.deals;
  v_card public.customer_cards := public.card_check(p_card);
begin
  if v_card.workspace_id <> p_workspace then
    raise exception 'You do not have access to this customer.' using errcode = '42501';
  end if;
  v := public.save_deal(p_workspace, p_deal, p_changes, null);
  if v.assigned_to is not null and not public.member_can_use_card(v.assigned_to, p_workspace, v_card.channel_id) then
    raise exception 'That person cannot use this channel.' using errcode = '22023';
  end if;
  update public.deals set card_id = p_card where id = v.id returning * into v;
  if exists (select 1 from public.deal_stages s where s.id = v.stage_id and s.kind = 'won') then
    update public.customer_cards set stage = 'customer', updated_by = auth.uid(), updated_at = now()
     where id = p_card and stage <> 'customer';
  end if;
  return v;
end $$;

create or replace function public.inbox_team(p_workspace uuid)
 RETURNS TABLE(channel_id uuid, user_id uuid, name text, avatar_url text, role text, is_me boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  select c.id, m.user_id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(coalesce(p.email, m.email, ''), '@', 1)),
         p.avatar_url,
         m.role::text,
         m.user_id = auth.uid()
    from public.connected_channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.status = 'active'
    left join public.profiles p on p.id = m.user_id
   where c.workspace_id = p_workspace
     and m.user_id is not null
     and (select public.crm_allowed(p_workspace))
     and public.can_use_channel(c.id)
     and public.member_can_use_channel(m.user_id, c.id)
  union all
  -- People from the link page belong to no channel (p380).
  select null, m.user_id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(coalesce(p.email, m.email, ''), '@', 1)),
         p.avatar_url, m.role::text, m.user_id = auth.uid()
    from public.workspace_members m
    left join public.profiles p on p.id = m.user_id
   where m.workspace_id = p_workspace and m.status = 'active' and m.user_id is not null
     and (select public.crm_allowed(p_workspace))
     and public.member_can_use_card(auth.uid(), p_workspace, null)
     and public.member_can_use_card(m.user_id, p_workspace, null);
$$;

-- ---------------------------------------------------------------- the lists --

create or replace function public.merge_cards(p_from uuid, p_to uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare f public.customer_cards;
begin
  select * into f from public.customer_cards where id = p_from;
  if f.id is null or p_from = p_to then return; end if;
  update public.customer_notes set card_id = p_to where card_id = p_from;
  update public.deals set card_id = p_to where card_id = p_from;
  update public.link_form_responses set card_id = p_to where card_id = p_from;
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
    email = coalesce(t.email, f.email),
    phone = coalesce(t.phone, case when t.channel_id is null then f.phone end),
    link_at = greatest(t.link_at, f.link_at),
    source = coalesce(t.source, case when f.created_at < t.created_at then f.source end),
    follow_up_at = coalesce(t.follow_up_at, f.follow_up_at),
    assigned_to = coalesce(t.assigned_to, f.assigned_to),
    promo = coalesce(t.promo, f.promo),
    promo_how = case when t.promo is null then f.promo_how else t.promo_how end,
    promo_at = case when t.promo is null then f.promo_at else t.promo_at end,
    promo_by = case when t.promo is null then f.promo_by else t.promo_by end
  where t.id = p_to;
end $$;

create or replace function public.crm_matches(p_workspace uuid, p_rules jsonb, p_hide text DEFAULT NULL::text)
 RETURNS TABLE(conversation_id uuid, channel_id uuid, customer_key text, platform text, person_name text, person_avatar text, phone text, last_message_at timestamp with time zone, last_in_at timestamp with time zone, card_id uuid, stage text, tags text[], follow_up_at timestamp with time zone, assigned_to uuid, heat smallint, promo text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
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
           coalesce(c.platform, (select h.provider::text from public.connected_channels h where h.id = k.channel_id), 'link') as platform,
           c.participant_name, c.participant_avatar, c.last_message_at, c.last_in_at,
           k.id as card_id, k.name, coalesce(k.stage, 'new') as stage, coalesce(k.tags, '{}') as tags, k.follow_up_at, k.assigned_to, k.heat, k.promo, k.email, k.phone as own_phone, k.link_at
      from chats c full join cards k on k.channel_id = c.channel_id and k.customer_key = c.customer_key
  ), named as (
    select p.*, case when p.platform = 'whatsapp' and p.customer_key ~ '^[0-9]{5,20}$' then p.customer_key else p.own_phone end as phone from people p
  )
  select n.id, n.channel_id, n.customer_key, n.platform, coalesce(n.participant_name, n.name, n.email, '+' || n.phone), n.participant_avatar,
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
           when 'never' then n.id is null and n.link_at is null
           when 'link' then n.link_at is not null
           else true end
     and (r.search is null
          or strpos(lower(coalesce(n.participant_name, '')), r.search) > 0
          or strpos(lower(coalesce(n.name, '')), r.search) > 0
          or strpos(n.email, r.search) > 0
          or exists (select 1 from unnest(n.tags) t where strpos(lower(t), r.search) > 0)
          or (char_length(r.digits) >= 4 and strpos(n.phone, r.digits) > 0));
$$;

create or replace function public.crm_people_board(p_workspace uuid, p_rules jsonb DEFAULT '{}'::jsonb, p_sort text DEFAULT 'recent'::text, p_hide text DEFAULT NULL::text, p_per integer DEFAULT 30, p_won_days integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  with hits as materialized (
    select h.*, k.stage_at, k.link_at, greatest(h.last_message_at, k.link_at) as last_at from public.crm_matches(p_workspace, p_rules, p_hide) h
      left join public.customer_cards k on k.id = h.card_id
     where p_won_days is null or h.stage <> 'customer' or k.stage_at >= now() - make_interval(days => p_won_days)
  ), money as materialized (
    select d.card_id, sum(d.value) filter (where s.kind = 'open') as open_value, sum(d.value) filter (where s.kind = 'won') as won_value
      from public.deals d join public.deal_stages s on s.id = d.stage_id
     where d.workspace_id = p_workspace and d.card_id is not null group by d.card_id
  ), ranked as (
    select h.*, case when h.stage = 'customer' then m.won_value when h.stage <> 'closed' then m.open_value end as value,
           row_number() over (partition by h.stage
             order by case when p_sort = 'heat' then h.heat end desc nulls last, h.last_at desc nulls last, lower(h.person_name), h.channel_id, h.customer_key) as n
      from hits h left join money m on m.card_id = h.card_id
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'promo', (select count(*) from hits where promo = 'yes'),
    'stages', coalesce((
      select jsonb_object_agg(t.stage, jsonb_build_object('total', t.total, 'value', t.value, 'rows', (
        select jsonb_agg((to_jsonb(r) - 'n' - 'last_at') || jsonb_build_object('line', l.line, 'line_file', l.file, 'line_out', l.out, 'line_at', l.at, 'link', case when w.kind is not null then jsonb_build_object('kind', w.kind, 'text', w.text, 'at', w.at) end) order by r.n)
          from ranked r
          left join lateral (
            select left(m.body, 160) as line, case when m.extra ? 'deleted' then 'deleted' else m.attachments -> 0 ->> 'type' end as file, m.direction = 'out' as out, m.sent_at as at
              from public.messages m where m.conversation_id = r.conversation_id order by m.sent_at desc limit 1) l on true
          -- No chat: what they did on the link page last.
          left join lateral (
            select x.* from (
              select 'form' as kind, coalesce(b.title, '') as text, f.created_at as at
                from public.link_form_responses f left join public.link_blocks b on b.id = f.block_id where f.card_id = r.card_id
              union all
              select 'order', d.title, d.created_at from public.deals d where d.card_id = r.card_id and d.order_id is not null) x
             order by x.at desc limit 1) w on r.conversation_id is null
         where r.stage = t.stage and r.n <= least(greatest(p_per, 1), 300))))
        from (select stage, count(*) as total, coalesce(sum(value), 0) as value from ranked group by stage) t), '{}'));
$$;

create or replace function public.crm_buyers(p_workspace uuid, p_search text DEFAULT NULL::text, p_show text DEFAULT 'all'::text, p_sort text DEFAULT 'recent'::text, p_hide text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  with sales as materialized (
    select d.card_id, count(*) as orders, sum(d.value) as spent, max(d.closed_at) as last_sale_at,
           bool_or(d.currency <> c.currency) as mixed
      from public.deals d join public.deal_stages s on s.id = d.stage_id
      left join public.crm_settings c on c.workspace_id = d.workspace_id
     where d.workspace_id = p_workspace and d.card_id is not null and s.kind = 'won' group by d.card_id
  ), hits as materialized (
    select h.*, coalesce(m.orders, 0) as orders, coalesce(m.spent, 0) as spent, m.last_sale_at, m.mixed, k.source,
           coalesce(m.last_sale_at, k.stage_at) as bought_at,
           coalesce(m.orders, 0) >= 2 as again,
           greatest(m.last_sale_at, k.stage_at, h.last_in_at, k.link_at) < now() - interval '60 days' as quiet
      from public.crm_matches(p_workspace, jsonb_build_object('search', p_search), p_hide) h
      join public.customer_cards k on k.id = h.card_id
      left join sales m on m.card_id = h.card_id
     where h.stage = 'customer' or m.orders > 0
  ), page as (
    select h.*, row_number() over (order by case when p_sort = 'spent' then h.spent end desc nulls last, h.bought_at desc, h.card_id) as n
      from hits h where case p_show when 'again' then h.again when 'quiet' then h.quiet else true end
     order by n limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'all', (select count(*) from hits),
    'again', (select count(*) from hits where again),
    'quiet', (select count(*) from hits where quiet),
    'rows', coalesce((
      select jsonb_agg((to_jsonb(g) - 'n' - 'again' - 'quiet' - 'mixed') || jsonb_build_object('campaign', public.crm_came_from(g.channel_id, g.customer_key, g.conversation_id),
               -- Paid in another currency than the one of the CRM: shown next to the total, never added to it.
               'other', case when g.mixed then (
                 select jsonb_agg(jsonb_build_object('currency', o.currency, 'amount', o.amount) order by o.currency) from (
                   select d.currency, sum(d.amount) as amount from public.deals d
                     join public.deal_stages s on s.id = d.stage_id and s.kind = 'won'
                     join public.crm_settings c on c.workspace_id = d.workspace_id and c.currency <> d.currency
                    where d.card_id = g.card_id group by d.currency) o) end) order by g.n)
        from page g), '[]'));
$$;

drop function if exists public.deal_board(uuid, timestamptz);
create or replace function public.deal_board(p_workspace uuid, p_since timestamp with time zone DEFAULT (now() - '31 days'::interval))
 RETURNS TABLE(id uuid, stage_id uuid, title text, value numeric, assigned_to uuid, created_by uuid, stage_at timestamp with time zone, closed_at timestamp with time zone, created_at timestamp with time zone, card_id uuid, conversation_id uuid, channel_id uuid, platform text, person_name text, person_avatar text, heat smallint, amount numeric, currency text, order_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  select d.id, d.stage_id, d.title, d.value, d.assigned_to, d.created_by,
         d.stage_at, d.closed_at, d.created_at, d.card_id,
         c.id, k.channel_id, coalesce(c.platform::text, h.provider::text, case when k.id is not null then 'link' end),
         coalesce(c.participant_name, k.name, case when k.customer_key ~ '^[0-9]{5,20}$' and h.provider::text = 'whatsapp' then '+' || k.customer_key end, k.email, '+' || k.phone),
         c.participant_avatar, k.heat, d.amount, d.currency, d.order_id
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
revoke all on function public.deal_board(uuid, timestamptz) from public, anon;
grant execute on function public.deal_board(uuid, timestamptz) to authenticated, service_role;

create or replace function public.save_crm_group(p_workspace uuid, p_group uuid, p_name text, p_rules jsonb)
 RETURNS crm_groups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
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
  if exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'stage', '[]')) x where x not in ('new', 'contacted', 'interested', 'customer', 'closed'))
     or exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'heat', '[]')) x where x not in ('cold', 'warm', 'hot', 'none'))
     or (select count(*) from jsonb_array_elements_text(coalesce(p_rules -> 'tags', '[]')) x) > 20
     or exists (select 1 from jsonb_array_elements_text(coalesce(p_rules -> 'tags', '[]')) x where char_length(x) not between 1 and 24)
     or coalesce(p_rules ->> 'promo', 'yes') not in ('yes', 'no', 'ask')
     or coalesce(p_rules ->> 'chat', 'week') not in ('week', 'month', 'quiet', 'never', 'link')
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

create or replace function public.open_crm(p_workspace uuid, p_currency text DEFAULT 'usd'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
declare
  v_new uuid;
begin
  perform public.crm_check(p_workspace);
  insert into public.crm_settings (workspace_id, currency)
  values (p_workspace, coalesce(
    -- They already sell on their link page: count in that currency.
    (select o.currency from public.link_orders o where o.workspace_id = p_workspace order by o.created_at desc limit 1),
    case when p_currency ~ '^[a-z]{3}$' then p_currency end, 'usd'))
  on conflict (workspace_id) do nothing
  returning workspace_id into v_new;
  if v_new is not null then
    insert into public.deal_stages (workspace_id, name, kind, position) values
      (p_workspace, 'New', 'open', 1),
      (p_workspace, 'Contacted', 'open', 2),
      (p_workspace, 'Interested', 'open', 3),
      (p_workspace, 'Converted', 'won', 100),
      (p_workspace, 'Lost', 'lost', 101);
  end if;
  perform public.crm_link_sync(p_workspace);
  return jsonb_build_object(
    'currency', (select currency from public.crm_settings where workspace_id = p_workspace),
    'can_manage', public.workspace_role(p_workspace) in ('owner', 'admin'),
    'stages', (select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind) order by s.position, s.id)
                 from public.deal_stages s where s.workspace_id = p_workspace));
end $$;

-- ----------------------------------------------------- from the link page --

/** The full number, digits only, or null when we cannot be sure whose it is.
 *  Keep in step with toPhone() in apps/web/src/lib/leads.ts; stricter with a
 *  number that starts with 0: it has to be a mobile number of p_country. */
create or replace function public.crm_phone(p_raw text, p_country text)
returns text language plpgsql immutable set search_path = public as $$
declare
  t text := btrim(coalesce(p_raw, ''));
  d text;
  v_cc text := '{"MY":"60","SG":"65","ID":"62","TH":"66","VN":"84","PH":"63","BN":"673","IN":"91","AE":"971","SA":"966","GB":"44","AU":"61","US":"1","CA":"1","BR":"55","HK":"852","CN":"86"}'::jsonb ->> coalesce(p_country, '');
  v_mobile jsonb := '{"60":"^1\\d{8,9}$","65":"^[89]\\d{7}$","62":"^8\\d{8,11}$","66":"^[689]\\d{8}$","84":"^[35789]\\d{8}$","63":"^9\\d{9}$","673":"^[278]\\d{6}$","91":"^[6-9]\\d{9}$","971":"^5\\d{8}$","966":"^5\\d{8}$","44":"^7\\d{9}$","61":"^4\\d{8}$","1":"^[2-9]\\d{9}$","55":"^\\d{10,11}$","852":"^[4-9]\\d{7}$","86":"^1\\d{10}$"}';
  v_own text := v_mobile ->> v_cc;
begin
  if t ~* '[a-z]{2}|[/,;&|\n]' or t ~* '\de\+?\d' then return null; end if;
  d := regexp_replace(regexp_replace(regexp_replace(t, '\(0\)', '', 'g'), '\.0+$', ''), '\D', '', 'g');
  if t !~ '^[''\s(]*\+' then
    if d like '00%' then d := substr(d, 3);
    elsif d like '0%' then
      d := ltrim(d, '0');
      if v_own is null or d !~ v_own then return null; end if;
      d := v_cc || d;
    elsif v_own is not null and d ~ v_own then d := v_cc || d;
    elsif not exists (select 1 from jsonb_each_text(v_mobile) m where starts_with(d, m.key) and substr(d, length(m.key) + 1) ~ m.value) then
      return null;
    end if;
  end if;
  -- "+60 012-345 6789"
  d := regexp_replace(d, '^(60|65|62|66|84|63|91|971|966|44|61|852|86)0+', '\1');
  return case when d ~ '^[1-9][0-9]{7,14}$' then d end;
end $$;
revoke all on function public.crm_phone(text, text) from public, anon, authenticated;

/** Puts a card without a channel on WhatsApp when we know their number: into the card they have there, or as a new one. */
create or replace function public.crm_link_place(p_card uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  k public.customer_cards;
  v_channel uuid;
  v_there uuid;
begin
  select * into k from public.customer_cards where id = p_card;
  if k.id is null or k.channel_id is not null or k.phone is null then return p_card; end if;
  select c.channel_id into v_channel from public.conversations c
   where c.workspace_id = k.workspace_id and c.platform::text = 'whatsapp' and c.customer_key = k.phone
   order by c.last_message_at desc nulls last limit 1;
  if v_channel is null then
    select o.channel_id into v_channel from public.customer_cards o join public.connected_channels h on h.id = o.channel_id and h.provider::text = 'whatsapp'
     where o.workspace_id = k.workspace_id and o.customer_key = k.phone order by o.updated_at desc limit 1;
  end if;
  if v_channel is null then
    -- Nobody knows them yet: the number the team writes with most lately.
    select h.id into v_channel from public.connected_channels h
     where h.workspace_id = k.workspace_id and h.provider::text = 'whatsapp' and h.status::text = 'connected'
     order by coalesce(h.metadata -> 'waHealth' ->> 'state', '') = 'BLOCKED',
              (select max(c.last_message_at) from public.conversations c where c.channel_id = h.id) desc nulls last, h.id limit 1;
  end if;
  if v_channel is null then return p_card; end if;
  select id into v_there from public.customer_cards where channel_id = v_channel and customer_key = k.phone;
  if v_there is null then
    update public.customer_cards set channel_id = v_channel, customer_key = phone, phone = null where id = p_card;
    return p_card;
  end if;
  perform public.merge_cards(p_card, v_there);
  delete from public.customer_cards where id = p_card;
  return v_there;
end $$;
revoke all on function public.crm_link_place(uuid) from public, anon, authenticated;

/** The card of someone from the link page: the one we have by number, then by email, or a new one. */
create or replace function public.crm_link_person(p_workspace uuid, p_phone text, p_email text, p_name text, p_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_name text := nullif(btrim(left(btrim(regexp_replace(coalesce(p_name, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), 80)), '');
begin
  -- Two answers at the same moment must not make two cards.
  perform pg_advisory_xact_lock(hashtextextended('crm_link:' || p_workspace::text, 0));
  if p_phone is not null then
    select k.id into v_id from public.customer_cards k left join public.connected_channels h on h.id = k.channel_id
     where k.workspace_id = p_workspace
       and ((k.channel_id is null and k.phone = p_phone) or (k.customer_key = p_phone and h.provider::text = 'whatsapp'))
     order by k.updated_at desc limit 1;
  end if;
  -- A number that writes to us already is a person of its own, whatever email was typed.
  if v_id is null and p_email is not null and not exists (
    select 1 from public.conversations c where c.workspace_id = p_workspace and c.platform::text = 'whatsapp' and c.customer_key = p_phone) then
    select k.id into v_id from public.customer_cards k
     where k.workspace_id = p_workspace and k.email = p_email order by k.channel_id is null, k.updated_at desc limit 1;
  end if;
  if v_id is null then
    if (select count(*) from public.customer_cards where workspace_id = p_workspace) >= 50000 then return null; end if;
    insert into public.customer_cards (workspace_id, customer_key, name, email, phone, link_at, source, created_at)
    values (p_workspace, 'link:' || gen_random_uuid(), v_name, p_email, p_phone, p_at, 'link', least(p_at, now())) returning id into v_id;
  else
    update public.customer_cards k set
      name = coalesce(k.name, v_name), email = coalesce(k.email, p_email),
      phone = coalesce(k.phone, case when k.channel_id is null then p_phone end),
      link_at = greatest(k.link_at, p_at), updated_at = now()
     where k.id = v_id;
  end if;
  return public.crm_link_place(v_id);
end $$;
revoke all on function public.crm_link_person(uuid, text, text, text, timestamptz) from public, anon, authenticated;

/** One form answer. Without an email or a number there is nobody to add. */
create or replace function public.crm_link_answer(p_response uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  r public.link_form_responses;
  v_email text;
  v_phone text;
  v_name text;
  v_card uuid;
begin
  select * into r from public.link_form_responses where id = p_response;
  if r.id is null then return null; end if;
  with a as (
    select btrim(e ->> 'value') as v, e ->> 'type' as type, coalesce(e ->> 'label', '') as label, n
      from jsonb_array_elements(r.answers) with ordinality as x(e, n) where jsonb_typeof(e -> 'value') = 'string'
  ), names as (
    select v, n, label ~* '\m(first|last|family|sur) ?name' as part from a
     where type = 'short' and label ~* '(\m(name|nama|nombre|nome|nom|naam)\M|full ?name|tên|ชื่อ|姓名|名字)'
       and label !~* '(company|business|brand|shop|store|user|account|product|pet|school|syarikat|kedai|perniagaan|sekolah|produk|empresa|toko|usaha)'
  )
  select
    (select lower(v) from a where (type = 'email' or (type = 'short' and label ~* 'e-?mail'))
        and v ~ '^[^\s@]{1,64}@[^\s@]{1,250}\.[^\s@]{2,}$' and char_length(v) <= 320 order by type <> 'email', n limit 1),
    (select p from (select public.crm_phone(v, r.country) as p, type, n from a
        where type = 'phone' or (type in ('short', 'number') and label ~* '(whats|phone|mobile|telefon|telepon|\mfon\M|\mtel\M|\mhp\M|điện thoại|โทร)')) y
       where p is not null order by type <> 'phone', n limit 1),
    coalesce((select string_agg(v, ' ' order by n) from (select * from names where part order by n limit 2) z),
             (select v from names order by n limit 1))
    into v_email, v_phone, v_name;
  if v_email is not null or v_phone is not null then
    v_card := public.crm_link_person(r.workspace_id, v_phone, v_email, v_name, r.created_at);
  end if;
  if v_phone is not null and exists (select 1 from jsonb_array_elements(r.answers) e where e ->> 'type' = 'consent' and e ->> 'value' = 'Yes') then
    -- Only for the number they typed next to the box.
    update public.customer_cards k set promo = 'yes', promo_at = r.created_at, promo_by = null, promo_how = left(coalesce(
        (select 'Ticked the box in "' || left(btrim(b.title), 80) || '"' from public.link_blocks b where b.id = r.block_id and btrim(b.title) <> ''),
        'Ticked the box in a form on your link page'), 120)
     where k.id = v_card and k.promo is null and v_phone = case when k.channel_id is null then k.phone else k.customer_key end;
  end if;
  update public.link_form_responses set card_id = v_card, crm_done = true where id = r.id;
  return v_card;
end $$;
revoke all on function public.crm_link_answer(uuid) from public, anon, authenticated;

/** One order: a paid sale of a customer. Called again when money went back. */
create or replace function public.crm_link_order(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  o public.link_orders;
  d public.deals;
  v_stage uuid;
  v_currency text;
  v_card uuid;
  v_paid numeric;
begin
  select * into o from public.link_orders where id = p_order;
  select currency into v_currency from public.crm_settings where workspace_id = o.workspace_id;
  select id into v_stage from public.deal_stages
   where workspace_id = o.workspace_id and kind = case when o.status = 'refunded' then 'lost' else 'won' end;
  -- Nobody opened the CRM yet: open_crm comes back for it.
  if o.id is null or v_currency is null or v_stage is null then return; end if;
  -- Stripe counts these in whole units; the others in cents. Keep in step with isZeroDecimal() in lib/linkSelling.ts.
  v_paid := round((case when o.status = 'refunded' then o.amount_total else greatest(o.amount_total - o.refunded_amount, 0) end)::numeric
    / case when o.currency in ('bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf') then 1 else 100 end, 2);
  select * into d from public.deals where order_id = o.id;
  if d.id is not null then
    update public.deals set amount = v_paid, value = case when currency = v_currency then v_paid else 0 end, updated_at = now(),
      stage_at = case when stage_id = v_stage then stage_at else now() end, stage_id = v_stage
     where id = d.id;
  elsif not o.crm_done then
    if nullif(btrim(o.buyer_email), '') is not null then
      v_card := public.crm_link_person(o.workspace_id, null, lower(btrim(o.buyer_email)), o.buyer_name, o.created_at);
    end if;
    insert into public.deals (workspace_id, stage_id, card_id, title, value, amount, currency, order_id, stage_at, closed_at, created_at)
    values (o.workspace_id, v_stage, v_card, coalesce(nullif(btrim(o.title), ''), 'Link page sale'),
            case when o.currency = v_currency then v_paid else 0 end, v_paid, o.currency, o.id, o.created_at, o.created_at, o.created_at);
    if o.status <> 'refunded' then
      update public.customer_cards set stage = 'customer', updated_at = now() where id = v_card and stage <> 'customer';
    end if;
  end if;
  update public.link_orders set crm_done = true where id = o.id and not crm_done;
end $$;
revoke all on function public.crm_link_order(uuid) from public, anon, authenticated;

/** What came in before the CRM was open, and people whose number got a WhatsApp since. */
create or replace function public.crm_link_sync(p_workspace uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v record;
begin
  for v in select id from public.link_form_responses where workspace_id = p_workspace and not crm_done order by created_at desc limit 500 for update skip locked loop
    begin
      perform public.crm_link_answer(v.id);
    exception when others then
      raise warning 'crm link answer %: %', v.id, sqlerrm;
      update public.link_form_responses set crm_done = true where id = v.id;
    end;
  end loop;
  for v in select id from public.link_orders where workspace_id = p_workspace and not crm_done order by created_at desc limit 500 for update skip locked loop
    begin
      perform public.crm_link_order(v.id);
    exception when others then
      raise warning 'crm link order %: %', v.id, sqlerrm;
    end;
  end loop;
  if exists (select 1 from public.connected_channels where workspace_id = p_workspace and provider::text = 'whatsapp' and status::text = 'connected') then
    for v in select id from public.customer_cards where workspace_id = p_workspace and channel_id is null and phone is not null limit 500 loop
      perform public.crm_link_place(v.id);
    end loop;
  end if;
exception when others then
  -- The CRM opens either way.
  raise warning 'crm link sync %: %', p_workspace, sqlerrm;
end $$;
revoke all on function public.crm_link_sync(uuid) from public, anon, authenticated;

-- The form and the order are saved whatever happens here.
create or replace function public.link_to_crm()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if public.crm_allowed(new.workspace_id) then
      if tg_table_name = 'link_orders' then perform public.crm_link_order(new.id);
      else perform public.crm_link_answer(new.id);
      end if;
    end if;
  exception when others then
    raise warning 'link to crm % %: %', tg_table_name, new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.link_to_crm() from public, anon, authenticated;
drop trigger if exists link_form_responses_crm on public.link_form_responses;
create trigger link_form_responses_crm after insert on public.link_form_responses for each row execute function public.link_to_crm();
drop trigger if exists link_orders_crm on public.link_orders;
create trigger link_orders_crm after insert or update of status, refunded_amount on public.link_orders for each row execute function public.link_to_crm();

-- Another currency for the CRM: link page sales in it count now, the others stop.
create or replace function public.crm_currency_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.deals set value = case when currency = new.currency then amount else 0 end
   where workspace_id = new.workspace_id and order_id is not null and amount is not null;
  return null;
end $$;
revoke all on function public.crm_currency_changed() from public, anon, authenticated;
drop trigger if exists crm_settings_currency on public.crm_settings;
create trigger crm_settings_currency after update of currency on public.crm_settings
  for each row when (old.currency is distinct from new.currency) execute function public.crm_currency_changed();

notify pgrst, 'reload schema';
