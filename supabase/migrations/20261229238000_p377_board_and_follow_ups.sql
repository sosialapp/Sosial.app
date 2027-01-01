-- P377 · Customers as a board (one column per stage) and follow-up messages of
-- a WhatsApp campaign (docs/whatsapp-power-plan.md, block 5). A follow-up is a
-- campaign of its own with a parent: up to three, some days after the first
-- message reached that person, and never to someone who answered or said stop.
-- Run this before the new web starts; the old web and the worker keep working.
-- Safe to run again.

create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $fn$
declare v text := pg_get_functiondef(p_fn);
begin
  if strpos(v, p_to) > 0 then return; end if;
  if strpos(v, p_from) = 0 then raise exception 'p377: % is not as expected', p_fn; end if;
  execute replace(v, p_from, p_to);
end $fn$;

/* ---------------------------------- board --------------------------------- */

-- Since when someone is in their stage.
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'customer_cards' and column_name = 'stage_at') then
    alter table public.customer_cards add column stage_at timestamptz;
    update public.customer_cards set stage_at = updated_at;
    alter table public.customer_cards alter column stage_at set default now();
    alter table public.customer_cards alter column stage_at set not null;
  end if;
end $$;

create or replace function public.card_stage_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.stage_at := now();
  return new;
end $$;
drop trigger if exists customer_cards_stage_at on public.customer_cards;
create trigger customer_cards_stage_at before update on public.customer_cards
  for each row when (old.stage is distinct from new.stage) execute function public.card_stage_at();

/**
 * Every stage with its first p_per people, how many there are and what their
 * deals are worth: open ones, and won ones for Converted. The last line of the
 * chat comes along. p_sort: recent or heat.
 */
create or replace function public.crm_people_board(p_workspace uuid, p_rules jsonb default '{}', p_sort text default 'recent', p_hide text default null, p_per integer default 30)
returns jsonb language sql stable security invoker set search_path = public as $$
  with hits as materialized (
    select * from public.crm_matches(p_workspace, p_rules, p_hide)
  ), money as materialized (
    select d.card_id, sum(d.value) filter (where s.kind = 'open') as open_value, sum(d.value) filter (where s.kind = 'won') as won_value
      from public.deals d join public.deal_stages s on s.id = d.stage_id
     where d.workspace_id = p_workspace and d.card_id is not null group by d.card_id
  ), ranked as (
    select h.*, case when h.stage = 'customer' then m.won_value when h.stage <> 'closed' then m.open_value end as value,
           row_number() over (partition by h.stage
             order by case when p_sort = 'heat' then h.heat end desc nulls last, h.last_message_at desc nulls last, lower(h.person_name), h.channel_id, h.customer_key) as n
      from hits h left join money m on m.card_id = h.card_id
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'promo', (select count(*) from hits where promo = 'yes'),
    'stages', coalesce((
      select jsonb_object_agg(t.stage, jsonb_build_object('total', t.total, 'value', t.value, 'rows', (
        select jsonb_agg((to_jsonb(r) - 'n') || jsonb_build_object(
                 'stage_at', (select k.stage_at from public.customer_cards k where k.id = r.card_id),
                 'line', l.line, 'line_file', l.file, 'line_out', l.out, 'line_at', l.at) order by r.n)
          from ranked r
          left join lateral (
            select left(m.body, 160) as line, case when m.extra ? 'deleted' then 'deleted' else m.attachments -> 0 ->> 'type' end as file, m.direction = 'out' as out, m.sent_at as at
              from public.messages m where m.conversation_id = r.conversation_id order by m.sent_at desc limit 1) l on true
         where r.stage = t.stage and r.n <= least(greatest(p_per, 1), 300))))
        from (select stage, count(*) as total, coalesce(sum(value), 0) as value from ranked group by stage) t), '{}'));
$$;

/* ------------------------------- follow-ups ------------------------------- */

alter table public.whatsapp_campaigns
  add column if not exists parent_id uuid references public.whatsapp_campaigns(id) on delete cascade,
  -- unread: did not open any message so far. noreply: did not answer.
  add column if not exists follow_who text check (follow_who in ('unread', 'noreply')),
  add column if not exists follow_days smallint check (follow_days between 1 and 30);
alter table public.whatsapp_campaigns drop constraint if exists whatsapp_campaigns_follow;
alter table public.whatsapp_campaigns add constraint whatsapp_campaigns_follow
  check ((parent_id is null) = (follow_who is null) and (parent_id is null) = (follow_days is null));
create index if not exists whatsapp_campaigns_parent on public.whatsapp_campaigns (parent_id) where parent_id is not null;

/**
 * Everyone who got, or still gets, the first message, and why they do not get
 * this follow-up:
 *   replied  wrote anything since then         read     opened one of the messages
 *   settled  bought, or is not interested      stopped, us, ask   as for a campaign
 */
create or replace function public.whatsapp_follow_people(p_campaign public.whatsapp_campaigns, p_category text, p_key text default null)
returns table (customer_key text, name text, first_at timestamptz, arrived boolean, why text)
language sql stable security definer set search_path = public as $$
  with series as materialized (
    select c.id from public.whatsapp_campaigns c where c.parent_id = p_campaign.parent_id or c.id = p_campaign.parent_id
  ), mine as materialized (
    select p.customer_key, bool_or(p.replied_at is not null) as replied, bool_or(p.read_at is not null) as opened, bool_or(p.stopped_at is not null) as stopped
      from public.whatsapp_campaign_people p
     where p.campaign_id in (select id from series) and (p_key is null or p.customer_key = p_key) group by p.customer_key
  )
  select f.customer_key, f.name, coalesce(f.sent_at, f.started_at), f.delivered_at is not null,
         case when s.stopped or k.promo = 'no' or exists (select 1 from public.promo_stops x where x.workspace_id = p_campaign.workspace_id and x.customer_key = f.customer_key) then 'stopped'
              when s.replied or exists (select 1 from public.conversations c
                     where c.channel_id = f.channel_id and c.customer_key = f.customer_key and c.last_in_at > f.started_at) then 'replied'
              when p_campaign.follow_who = 'unread' and s.opened then 'read'
              when k.stage = 'closed' or exists (select 1 from public.deals d join public.deal_stages g on g.id = d.stage_id
                     where d.card_id = k.id and g.kind = 'won' and d.closed_at > f.started_at) then 'settled'
              when p_category = 'marketing' and public.whatsapp_is_us(f.customer_key) then 'us'
              when p_category = 'marketing' and k.promo is distinct from 'yes' then 'ask' end
    from public.whatsapp_campaign_people f
    join mine s on s.customer_key = f.customer_key
    left join public.customer_cards k on k.channel_id = f.channel_id and k.customer_key = f.customer_key
   where f.campaign_id = p_campaign.parent_id and f.status in ('waiting', 'sending', 'sent') and f.customer_key not like 'gone:%'
     and (p_key is null or f.customer_key = p_key);
$$;

-- As p376; for a follow-up it is the people of the first message.
create or replace function public.whatsapp_campaign_audience(p_campaign public.whatsapp_campaigns, p_category text)
returns table (customer_key text, name text, why text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_first public.whatsapp_campaigns;
begin
  if p_campaign.parent_id is not null then
    select * into v_first from public.whatsapp_campaigns c where c.id = p_campaign.parent_id;
    if v_first.status = 'draft' then
      return query select * from public.whatsapp_campaign_audience(v_first, p_category);
    else
      return query select f.customer_key, f.name, f.why from public.whatsapp_follow_people(p_campaign, p_category) f;
    end if;
    return;
  end if;
  return query
  with hits as materialized (
    select m.customer_key, m.person_name, m.promo, m.last_in_at
      from public.crm_matches(p_campaign.workspace_id, p_campaign.audience || jsonb_build_object('channel', p_campaign.channel_id)) m
     where m.platform = 'whatsapp'
       and coalesce(p_campaign.audience ->> 'channel', p_campaign.channel_id::text) = p_campaign.channel_id::text
  ), rested as materialized (
    select distinct p.customer_key from public.whatsapp_campaign_people p join public.whatsapp_campaigns c on c.id = p.campaign_id
     where p.channel_id = p_campaign.channel_id and p.started_at > now() - make_interval(days => p_campaign.rest_days)
       and p.status in ('sending', 'sent') and not c.test and p_campaign.rest_days > 0
  )
  select h.customer_key, h.person_name,
         case when h.promo = 'no' or exists (select 1 from public.promo_stops s where s.workspace_id = p_campaign.workspace_id and s.customer_key = h.customer_key) then 'stopped'
              when p_category = 'marketing' and public.whatsapp_is_us(h.customer_key) then 'us'
              when h.promo is distinct from 'yes' and (p_category = 'marketing' or h.last_in_at is null) then 'ask'
              when h.customer_key in (select r.customer_key from rested r) then 'rest' end
    from hits h;
end $$;

/** p_draft: any of who, days, template_id, values. Returns the id. */
create or replace function public.whatsapp_follow_save(p_parent uuid, p_follow uuid, p_draft jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_first public.whatsapp_campaigns;
  v_ch public.connected_channels;
  v public.whatsapp_campaigns;
  d jsonb := coalesce(p_draft, '{}');
begin
  select * into v_first from public.whatsapp_campaigns where id = p_parent and not test and parent_id is null for update;
  if v_first.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  v_ch := public.whatsapp_campaign_check_access(v_first.channel_id);
  if v_first.status = 'cancelled' then raise exception 'This campaign was cancelled, so nothing can follow it.' using errcode = '22023'; end if;
  if p_follow is null then
    if (select count(*) from public.whatsapp_campaigns where parent_id = v_first.id and status <> 'cancelled') >= 3 then
      raise exception 'A campaign can have three follow-ups.' using errcode = '22023';
    end if;
    v.id := gen_random_uuid(); v.follow_who := 'noreply'; v.values := '{}';
    v.follow_days := least(30, 2 + coalesce((select max(follow_days) from public.whatsapp_campaigns where parent_id = v_first.id and status <> 'cancelled'), 0));
  else
    select * into v from public.whatsapp_campaigns where id = p_follow and parent_id = v_first.id for update;
    if v.id is null then raise exception 'This follow-up is gone. Reload the page.' using errcode = '22023'; end if;
    if v.status <> 'draft' then raise exception 'This follow-up has started, so it cannot be changed.' using errcode = '22023'; end if;
  end if;
  if d ? 'who' then
    if coalesce(d ->> 'who', '') not in ('unread', 'noreply') then raise exception 'Pick who gets it.' using errcode = '22023'; end if;
    v.follow_who := d ->> 'who';
  end if;
  if d ? 'days' then
    if coalesce(d ->> 'days', '') !~ '^[0-9]{1,2}$' or (d ->> 'days')::integer not between 1 and 30 then raise exception 'Pick 1 to 30 days.' using errcode = '22023'; end if;
    v.follow_days := (d ->> 'days')::smallint;
  end if;
  if d ? 'template_id' then
    v.template_id := nullif(d ->> 'template_id', '')::uuid;
    if v.template_id is not null and not exists (select 1 from public.whatsapp_templates t
         where t.id = v.template_id and t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId') then
      raise exception 'This template is gone. Pick another one.' using errcode = '22023';
    end if;
  end if;
  if d ? 'values' then
    if jsonb_typeof(d -> 'values') <> 'object' or length((d -> 'values')::text) > 20000 then raise exception 'These words are too long.' using errcode = '22023'; end if;
    v.values := d -> 'values';
  end if;
  insert into public.whatsapp_campaigns as c (id, workspace_id, channel_id, parent_id, follow_who, follow_days, rest_days, template_id, "values", created_by)
  values (v.id, v_ch.workspace_id, v_ch.id, v_first.id, v.follow_who, v.follow_days, 0, v.template_id, v.values, auth.uid())
  on conflict (id) do update set follow_who = excluded.follow_who, follow_days = excluded.follow_days, template_id = excluded.template_id, "values" = excluded.values, updated_at = now();
  return v.id;
end $$;

/** Who could still get it, what that costs at most, and why it cannot start. */
create or replace function public.whatsapp_follow_look(p_follow public.whatsapp_campaigns)
returns jsonb language sql stable security definer set search_path = public as $$
  select public.whatsapp_campaign_look(p_follow) || jsonb_build_object('id', p_follow.id, 'problem', coalesce(
    public.whatsapp_campaign_no(p_follow),
    case when exists (select 1 from public.whatsapp_campaigns o where o.parent_id = p_follow.parent_id and o.id <> p_follow.id and o.follow_days = p_follow.follow_days and o.status <> 'cancelled')
         then 'Two follow-ups are on the same day. Give each its own day.' end));
$$;

create or replace function public.whatsapp_campaign_check(p_campaign uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.whatsapp_campaigns;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign and not test;
  if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id);
  if v.parent_id is not null then return public.whatsapp_follow_look(v); end if;
  return public.whatsapp_campaign_look(v) || jsonb_build_object('problem', public.whatsapp_campaign_no(v),
    'followUps', coalesce((select jsonb_agg(public.whatsapp_follow_look(c) order by c.follow_days, c.created_at) from public.whatsapp_campaigns c where c.parent_id = v.id and c.status = 'draft'), '[]'));
end $$;

/** Puts one follow-up in line. Who gets it is decided per person, on their day. */
create or replace function public.whatsapp_follow_start(p_follow uuid, p_look jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_first public.whatsapp_campaigns;
  v_t public.whatsapp_templates;
  v_at timestamptz;
begin
  select * into v from public.whatsapp_campaigns where id = p_follow for update;
  select * into v_first from public.whatsapp_campaigns where id = v.parent_id;
  select * into v_t from public.whatsapp_templates where id = v.template_id;
  v_at := greatest(now(), coalesce(v_first.started_at, v_first.start_at, now()) + make_interval(days => v.follow_days));
  update public.whatsapp_campaigns set
    status = 'scheduled', start_at = v_at, next_at = v_at,
    name = left(v_first.name, 45) || ', follow-up ' || (select count(*) from public.whatsapp_campaigns o where o.parent_id = v.parent_id and o.status <> 'cancelled' and o.follow_days <= v.follow_days),
    from_hour = v_first.from_hour, to_hour = v_first.to_hour, per_hour = v_first.per_hour,
    template = jsonb_build_object('name', v_t.name, 'language', v_t.language, 'category', v_t.category, 'format', v_t.format, 'components', v_t.components, 'file', v_t.file),
    people = (p_look ->> 'people')::integer, cost = (p_look ->> 'cost')::numeric, currency = p_look ->> 'currency',
    created_by = coalesce(auth.uid(), created_by), updated_at = now()
   where id = v.id;
end $$;

/** Starts it, with its follow-ups. p_people and p_cost: what the person saw, follow-ups included; more than that never goes out. */
create or replace function public.whatsapp_campaign_go(p_campaign uuid, p_people integer, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_t public.whatsapp_templates;
  v_first public.whatsapp_campaigns;
  v_look jsonb;
  v_next jsonb;
  v_cost numeric;
  v_no text;
  x jsonb;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign and not test for update;
  if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id);
  if v.status <> 'draft' then raise exception 'This campaign has already started.' using errcode = '22023'; end if;
  if v.parent_id is not null then
    select * into v_first from public.whatsapp_campaigns where id = v.parent_id;
    if v_first.status = 'draft' then raise exception 'Send the first message of this campaign first.' using errcode = '22023'; end if;
    if v_first.status = 'cancelled' then raise exception 'This campaign was cancelled, so nothing can follow it.' using errcode = '22023'; end if;
  elsif v.name = '' then
    raise exception 'Give the campaign a name.' using errcode = '22023';
  end if;
  v_look := public.whatsapp_campaign_check(v.id);
  v_no := v_look ->> 'problem';
  if v_no is not null then raise exception '%', v_no using errcode = '22023'; end if;
  if (v_look ->> 'people')::integer = 0 then
    raise exception '%', case when v.parent_id is null then 'Nobody in this group can get this message.' else 'Nobody is left for this follow-up.' end using errcode = '22023';
  end if;
  v_next := coalesce(v_look -> 'followUps', '[]');
  for x in select value from jsonb_array_elements(v_next) loop
    if x ->> 'problem' is not null then raise exception 'Follow-up: %', x ->> 'problem' using errcode = '22023'; end if;
  end loop;
  v_cost := (v_look ->> 'cost')::numeric + coalesce((select sum((e ->> 'cost')::numeric) from jsonb_array_elements(v_next) e), 0);
  if (v_look ->> 'people')::integer > coalesce(p_people, 0) or v_cost > coalesce(p_cost, 0) + 0.01 then
    raise exception 'The group or the price changed a moment ago. Look at the new numbers, then send again.' using errcode = '22023';
  end if;
  if v.parent_id is not null then
    perform public.whatsapp_follow_start(v.id, v_look);
    perform public.whatsapp_campaigns_tick();
    return;
  end if;
  select * into v_t from public.whatsapp_templates where id = v.template_id;
  insert into public.whatsapp_campaign_people (campaign_id, channel_id, customer_key, name)
  select v.id, v.channel_id, a.customer_key, a.name from public.whatsapp_campaign_audience(v, v_t.category) a where a.why is null
  on conflict do nothing;
  update public.whatsapp_campaigns set
    status = case when v.start_at > now() then 'scheduled' else 'sending' end,
    started_at = case when v.start_at > now() then null else now() end,
    next_at = greatest(coalesce(v.start_at, now()), now()),
    template = jsonb_build_object('name', v_t.name, 'language', v_t.language, 'category', v_t.category, 'format', v_t.format, 'components', v_t.components, 'file', v_t.file),
    people = (v_look ->> 'people')::integer, left_out = v_look -> 'out', cost = (v_look ->> 'cost')::numeric, currency = v_look ->> 'currency',
    created_by = coalesce(auth.uid(), created_by), updated_at = now()
   where id = v.id;
  for x in select value from jsonb_array_elements(v_next) loop
    perform public.whatsapp_follow_start((x ->> 'id')::uuid, x);
  end loop;
  perform public.whatsapp_campaigns_tick();
end $$;

/** p_what: pause, resume, cancel, delete, copy. Copy returns the new draft's id. */
create or replace function public.whatsapp_campaign_do(p_campaign uuid, p_what text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_new uuid;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign and not test for update;
  if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id);
  if p_what = 'pause' and v.status in ('scheduled', 'sending') then
    update public.whatsapp_campaigns set status = 'paused', why = null, waits = null, next_at = null, updated_at = now() where id = v.id;
  elsif p_what = 'resume' and v.status = 'paused' then
    update public.whatsapp_campaigns set
      status = case when v.started_at is null and v.start_at > now() then 'scheduled' else 'sending' end,
      started_at = case when v.started_at is null and v.start_at > now() then null else coalesce(v.started_at, now()) end,
      why = null, waits = null, resumed_at = now(), next_at = case when v.started_at is null then greatest(coalesce(v.start_at, now()), now()) else now() end, updated_at = now()
     where id = v.id;
    perform public.whatsapp_campaigns_tick();
  elsif p_what = 'cancel' and v.status in ('scheduled', 'sending', 'paused') then
    -- Cancelling the first message cancels what would follow it.
    delete from public.whatsapp_campaigns where parent_id = v.id and status = 'draft';
    update public.whatsapp_campaign_people p set status = 'skipped', reason = 'You cancelled the campaign.'
      from public.whatsapp_campaigns c where c.id = p.campaign_id and (c.id = v.id or c.parent_id = v.id) and p.status = 'waiting';
    update public.whatsapp_campaigns set status = 'cancelled', why = null, waits = null, next_at = null, finished_at = now(), updated_at = now()
     where id = v.id or (parent_id = v.id and status in ('scheduled', 'sending', 'paused'));
  elsif p_what = 'delete' and v.status in ('draft', 'done', 'cancelled') then
    if exists (select 1 from public.whatsapp_campaigns where parent_id = v.id and status in ('scheduled', 'sending', 'paused')) then
      raise exception 'Its follow-ups are still running. Cancel them first.' using errcode = '22023';
    end if;
    delete from public.whatsapp_campaigns where id = v.id;
  elsif p_what = 'copy' and v.parent_id is null then
    v_new := public.whatsapp_campaign_save(v.channel_id, null, jsonb_build_object(
      'name', left(v.name, 53) || ' (copy)', 'audience', v.audience, 'rest_days', v.rest_days, 'values', v.values,
      'per_hour', v.per_hour, 'from_hour', v.from_hour, 'to_hour', v.to_hour));
    update public.whatsapp_campaigns c set template_id = v.template_id where c.id = v_new;
    insert into public.whatsapp_campaigns (workspace_id, channel_id, parent_id, follow_who, follow_days, rest_days, template_id, "values", created_by)
    select c.workspace_id, c.channel_id, v_new, c.follow_who, c.follow_days, 0, c.template_id, c.values, auth.uid()
      from public.whatsapp_campaigns c where c.parent_id = v.id and c.status <> 'cancelled';
  else
    raise exception 'This campaign changed a moment ago. Reload the page.' using errcode = '22023';
  end if;
  return v_new;
end $$;

-- The form of a campaign cannot open a follow-up, and follow-ups are not drafts of their own.
select pg_temp.patch('public.whatsapp_campaign_save(uuid, uuid, jsonb)', $$channel_id = v_ch.id and not test for update$$, $$channel_id = v_ch.id and not test and parent_id is null for update$$);
select pg_temp.patch('public.whatsapp_campaign_save(uuid, uuid, jsonb)', $$status = 'draft' and not test) >= 50$$, $$status = 'draft' and not test and parent_id is null) >= 50$$);

/**
 * Before a follow-up sends: everyone whose day has come joins the line, once.
 * True when there is someone in line or it is over; false when it has to wait.
 */
create or replace function public.whatsapp_follow_fill(p_follow public.whatsapp_campaigns)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_first public.whatsapp_campaigns;
  v_category text;
  v_due timestamptz;
begin
  select * into v_first from public.whatsapp_campaigns where id = p_follow.parent_id;
  if v_first.status not in ('sending', 'done') then
    update public.whatsapp_campaigns set waits = 'first', next_at = now() + interval '10 minutes' where id = p_follow.id;
    return false;
  end if;
  v_category := coalesce(p_follow.template ->> 'category', 'marketing');
  insert into public.whatsapp_campaign_people (campaign_id, channel_id, customer_key, name)
  select p_follow.id, p_follow.channel_id, f.customer_key, f.name from public.whatsapp_follow_people(p_follow, v_category) f
   where f.why is null and f.arrived and f.first_at + make_interval(days => p_follow.follow_days) <= now()
     -- Never two messages of a series close together.
     and not exists (select 1 from public.whatsapp_campaign_people o join public.whatsapp_campaigns c on c.id = o.campaign_id
                      where c.parent_id = p_follow.parent_id and c.id <> p_follow.id and o.customer_key = f.customer_key
                        and (o.status = 'waiting' or o.started_at > now() - interval '20 hours'))
  on conflict do nothing;
  if exists (select 1 from public.whatsapp_campaign_people where campaign_id = p_follow.id and status in ('waiting', 'sending')) then return true; end if;
  -- Someone's day is still to come. A first message that did not arrive three days after that is given up.
  select min(coalesce(f.first_at, now()) + make_interval(days => p_follow.follow_days)) into v_due
    from public.whatsapp_follow_people(p_follow, v_category) f
   where f.why is null and (f.arrived or f.first_at is null or f.first_at > now() - make_interval(days => p_follow.follow_days + 3))
     and not exists (select 1 from public.whatsapp_campaign_people o where o.campaign_id = p_follow.id and o.customer_key = f.customer_key);
  if v_due is null and v_first.status = 'done' then return true; end if;
  update public.whatsapp_campaigns set waits = 'follow', next_at = greatest(now() + interval '10 minutes', least(coalesce(v_due, now()), now() + interval '1 hour')) where id = p_follow.id;
  return false;
end $$;
select pg_temp.patch('public.whatsapp_campaign_next(uuid, integer)', $$if v.status is distinct from 'sending' then return '{}'; end if;$$,
  $$if v.status is distinct from 'sending' then return '{}'; end if;
  if v.parent_id is not null and not public.whatsapp_follow_fill(v) then return '{}'; end if;$$);

-- Between joining the line and their turn, someone can still answer.
select pg_temp.patch('public.whatsapp_campaign_person_start(uuid, jsonb)', $$'They have not agreed to promotions any more.'$$, $$'They have not agreed to promotions any more.'
      when c.parent_id is not null and exists (select 1 from public.whatsapp_follow_people(c, c.template ->> 'category', p.customer_key) f where f.why is not null)
        then 'They answered, opened it or bought before their turn came.'$$);

/* ------------------------------ what pages see ---------------------------- */

create or replace function public.whatsapp_campaign_json(p_campaign public.whatsapp_campaigns)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', p_campaign.id, 'name', p_campaign.name, 'status', p_campaign.status, 'why', p_campaign.why, 'waits', p_campaign.waits,
    'audience', p_campaign.audience, 'restDays', p_campaign.rest_days, 'templateId', p_campaign.template_id, 'values', p_campaign.values,
    'startAt', p_campaign.start_at, 'perHour', p_campaign.per_hour, 'fromHour', p_campaign.from_hour, 'toHour', p_campaign.to_hour,
    'people', p_campaign.people, 'cost', p_campaign.cost, 'currency', p_campaign.currency, 'nextAt', p_campaign.next_at,
    'createdAt', p_campaign.created_at, 'startedAt', p_campaign.started_at, 'finishedAt', p_campaign.finished_at,
    'numbers', public.whatsapp_campaign_numbers(p_campaign.id))
    || case when p_campaign.parent_id is not null
         then jsonb_build_object('parentId', p_campaign.parent_id, 'who', p_campaign.follow_who, 'days', p_campaign.follow_days,
                'parentName', (select f.name from public.whatsapp_campaigns f where f.id = p_campaign.parent_id))
         else jsonb_build_object('followUps', coalesce((select jsonb_agg(public.whatsapp_campaign_json(c) order by c.follow_days, c.created_at)
                from public.whatsapp_campaigns c where c.parent_id = p_campaign.id), '[]')) end;
$$;
select pg_temp.patch('public.whatsapp_campaigns_get(uuid)', $$where channel_id = v_ch.id and not test order by$$, $$where channel_id = v_ch.id and not test and parent_id is null order by$$);
-- What a follow-up can still say on the results page: the approved templates.
select pg_temp.patch('public.whatsapp_campaign_get(uuid)', $$'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'), 'test', v.test,$$,
  $$'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'), 'test', v.test,
    'templates', case when v.parent_id is null and not v.test then coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'category', t.category, 'status', t.status,
               'format', t.format, 'components', t.components, 'file', t.file) order by t.name, t.language)
        from public.whatsapp_templates t
       where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId' and t.status = 'approved' and t.category in ('utility', 'marketing')), '[]') else '[]' end,$$);

/* --------------------------------- grants --------------------------------- */

revoke execute on function
  public.card_stage_at(), public.crm_people_board(uuid, jsonb, text, text, integer), public.whatsapp_follow_people(public.whatsapp_campaigns, text, text),
  public.whatsapp_campaign_audience(public.whatsapp_campaigns, text), public.whatsapp_follow_save(uuid, uuid, jsonb),
  public.whatsapp_follow_look(public.whatsapp_campaigns), public.whatsapp_follow_start(uuid, jsonb), public.whatsapp_follow_fill(public.whatsapp_campaigns)
  from public, anon, authenticated;
grant execute on function public.crm_people_board(uuid, jsonb, text, text, integer), public.whatsapp_follow_save(uuid, uuid, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
