-- P376 · The pipeline (New, Contacted, Interested, Converted) and WhatsApp
-- campaigns with their results (docs/whatsapp-power-plan.md, blocks 3 and 4).
-- One template to many people, slowly, never twice to the same person, and it
-- stops by itself when Meta says something is wrong. Run this before the new
-- worker and web start; the old ones keep working. Safe to run again.

-- Changes one line of a function that already exists, or stops the migration
-- when that line is not there.
create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $fn$
declare v text := pg_get_functiondef(p_fn);
begin
  if strpos(v, p_to) > 0 then return; end if;
  if strpos(v, p_from) = 0 then raise exception 'p376: % is not as expected', p_fn; end if;
  execute replace(v, p_from, p_to);
end $fn$;

/* -------------------------------- pipeline -------------------------------- */

-- "customer" shows as Converted and "closed" as Not interested.
alter table public.customer_cards drop constraint if exists customer_cards_stage_check;
alter table public.customer_cards add constraint customer_cards_stage_check check (stage in ('new', 'contacted', 'interested', 'customer', 'closed'));
select pg_temp.patch('public.change_card(uuid, jsonb)', $$not in ('new', 'interested', 'customer', 'closed')$$, $$not in ('new', 'contacted', 'interested', 'customer', 'closed')$$);
select pg_temp.patch('public.save_crm_group(uuid, uuid, text, jsonb)', $$not in ('new', 'interested', 'customer', 'closed')$$, $$not in ('new', 'contacted', 'interested', 'customer', 'closed')$$);

-- Writing to someone new makes them Contacted. Nothing else moves by itself,
-- except that a won deal makes them Converted (p360).
create or replace function public.card_contacted(p_channel uuid, p_key text)
returns void language sql security definer set search_path = public as $$
  insert into public.customer_cards as k (workspace_id, channel_id, customer_key, stage)
  select c.workspace_id, c.id, p_key, 'contacted' from public.connected_channels c
   where c.id = p_channel and coalesce(p_key, '') <> '' and public.crm_allowed(c.workspace_id)
  on conflict (channel_id, customer_key) do update set stage = 'contacted', updated_at = now() where k.stage = 'new';
$$;

-- A person here answers in Sosial (automatic answers do not count) ...
create or replace function public.job_contacted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.card_contacted(c.channel_id, c.customer_key)
       from public.conversations c where c.id = (new.payload ->> 'conversation_id')::uuid;
  exception when others then
    raise warning 'contacted failed for job %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists job_contacted on public.job_queue;
create trigger job_contacted after insert on public.job_queue
  for each row when (new.kind = 'send_message' and new.payload ? 'conversation_id'
                     and not new.payload ?| array['ai_auto', 'auto_event_id', 'zap_action_id', 'reaction'])
  execute function public.job_contacted();

-- ... or on the phone, in the WhatsApp Business app.
create or replace function public.phone_contacted()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.card_contacted(c.channel_id, c.customer_key) from public.conversations c where c.id = new.conversation_id;
  exception when others then
    raise warning 'contacted failed for message %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists messages_phone_contacted on public.messages;
create trigger messages_phone_contacted after insert on public.messages
  for each row when (new.direction = 'out' and new.source = 'phone') execute function public.phone_contacted();

-- New deal boards start with the same steps.
select pg_temp.patch('public.open_crm(uuid, text)', $$(p_workspace, 'Interested', 'open', 2),$$, $$(p_workspace, 'Contacted', 'open', 2),$$);
select pg_temp.patch('public.open_crm(uuid, text)', $$(p_workspace, 'Quote sent', 'open', 3),$$, $$(p_workspace, 'Interested', 'open', 3),$$);
select pg_temp.patch('public.open_crm(uuid, text)', $$(p_workspace, 'Won', 'won', 100),$$, $$(p_workspace, 'Converted', 'won', 100),$$);

-- Boards nobody touched get them too. "Quote sent" stays while deals are in it.
do $$
declare v_ws uuid;
begin
  for v_ws in
    select workspace_id from public.deal_stages group by workspace_id
    having array_agg(name || ':' || kind order by position, id) = array['New:open', 'Interested:open', 'Quote sent:open', 'Won:won', 'Lost:lost']
  loop
    delete from public.deal_stages s where s.workspace_id = v_ws and s.name = 'Quote sent' and not exists (select 1 from public.deals d where d.stage_id = s.id);
    update public.deal_stages set position = position + 1 where workspace_id = v_ws and kind = 'open' and name <> 'New';
    insert into public.deal_stages (workspace_id, name, kind, position) values (v_ws, 'Contacted', 'open', 2);
    update public.deal_stages set name = 'Converted' where workspace_id = v_ws and kind = 'won';
  end loop;
end $$;

/* --------------------------------- tables --------------------------------- */

create table if not exists public.whatsapp_campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  name text not null default '' check (char_length(name) <= 60),
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'paused', 'done', 'cancelled')),
  why text,                              -- why Sosial paused it
  waits text,                            -- limit, hours, pace, look, busy: why nothing goes out this minute
  test boolean not null default false,   -- one message to yourself; never in the list
  -- who: the filters of a group (crm_matches), on this number only
  audience jsonb not null default '{}',
  rest_days smallint not null default 1 check (rest_days between 0 and 30),
  -- what
  template_id uuid references public.whatsapp_templates(id) on delete set null,
  template jsonb,                        -- how it looked, and its kind, when it was started
  "values" jsonb not null default '{}',
  -- when
  start_at timestamptz,
  per_hour integer check (per_hour between 10 and 10000),
  from_hour smallint not null default 9 check (from_hour between 0 and 23),
  to_hour smallint not null default 21 check (to_hour between 1 and 24),
  -- what the person who started it saw
  people integer,
  left_out jsonb,
  cost numeric,
  currency text,
  next_at timestamptz,                   -- when the sender looks at it again
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  resumed_at timestamptz,
  finished_at timestamptz,
  check (from_hour < to_hour)
);
create index if not exists whatsapp_campaigns_channel on public.whatsapp_campaigns (channel_id, created_at desc);
create index if not exists whatsapp_campaigns_due on public.whatsapp_campaigns (next_at) where status in ('scheduled', 'sending');

create table if not exists public.whatsapp_campaign_people (
  id uuid primary key default gen_random_uuid(),   -- also the id of the message in the chat
  campaign_id uuid not null references public.whatsapp_campaigns(id) on delete cascade,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  customer_key text not null,
  name text,
  status text not null default 'waiting' check (status in ('waiting', 'sending', 'sent', 'failed', 'skipped')),
  code integer,                          -- Meta's error
  reason text,                           -- in words
  external_id text,
  said jsonb,                            -- the message as this person got it: body, extra, file
  started_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  replied_at timestamptz,
  pressed boolean not null default false,
  stopped_at timestamptz,
  unique (campaign_id, customer_key)
);
create index if not exists whatsapp_campaign_people_status on public.whatsapp_campaign_people (campaign_id, status);
create index if not exists whatsapp_campaign_people_who on public.whatsapp_campaign_people (channel_id, customer_key, started_at desc);
create index if not exists whatsapp_campaign_people_day on public.whatsapp_campaign_people (channel_id, started_at) where started_at is not null;
create index if not exists whatsapp_campaign_people_external on public.whatsapp_campaign_people (external_id) where external_id is not null;

alter table public.whatsapp_campaigns enable row level security;
alter table public.whatsapp_campaign_people enable row level security;
revoke all on public.whatsapp_campaigns, public.whatsapp_campaign_people from public, anon, authenticated;
grant all on public.whatsapp_campaigns, public.whatsapp_campaign_people to service_role;

/* ------------------------------ small helpers ----------------------------- */

-- Meta takes no promotions to numbers of the United States. +1 is shared with
-- Canada and the Caribbean, so Canada's area codes are left alone.
create or replace function public.whatsapp_is_us(p_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select case when public.whatsapp_is_phone(p_id)
    then p_id ~ '^1[2-9][0-9]{9}$' and public.whatsapp_market(p_id) = 'North America' and substr(p_id, 2, 3) <> all (array[
      '204','226','236','249','250','257','263','289','306','343','354','365','367','368','382','403','416','418','428','431','437','438','450',
      '460','468','474','506','514','519','548','579','581','584','587','604','613','639','647','672','683','705','709','742','753','778','780',
      '782','807','819','825','867','873','879','902','905','942'])
    else upper(coalesce(p_id, '')) like 'US.%' end;
$$;

-- What counts as "the same template": its words and buttons. Meta gives a new
-- link to its example photo each time, so the parts themselves never match.
create or replace function public.whatsapp_template_words(p_components jsonb)
returns text language sql immutable as $$
  select coalesce(string_agg(concat_ws('|', upper(c ->> 'type'), upper(c ->> 'format'), c ->> 'text',
           (select string_agg(concat_ws('~', b ->> 'type', b ->> 'text', b ->> 'url', b ->> 'phone_number'), '+' order by m)
              from jsonb_array_elements(case when jsonb_typeof(c -> 'buttons') = 'array' then c -> 'buttons' else '[]' end) with ordinality as y(b, m))), E'\n' order by n), '')
    from jsonb_array_elements(coalesce(p_components, '[]')) with ordinality as x(c, n);
$$;

create or replace function public.whatsapp_zone(p_channel public.connected_channels)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select name from pg_timezone_names where name = p_channel.metadata ->> 'waZone'), 'UTC');
$$;

-- How many people this business may write to first in 24 hours. Null: no limit.
-- Until Meta tells us, the smallest one.
create or replace function public.whatsapp_day_limit(p_channel public.connected_channels)
returns integer language sql immutable as $$
  select case when p_channel.metadata ->> 'waLimit' ~ '^[0-9]{1,8}$' then (p_channel.metadata ->> 'waLimit')::integer
              when p_channel.metadata ->> 'waLimit' = 'none' then null else 250 end;
$$;

-- Everyone who got a template in the last 24 hours, on every number of the
-- same WhatsApp account that is here.
create or replace function public.whatsapp_day_used(p_channel public.connected_channels)
returns integer language sql stable security definer set search_path = public as $$
  with numbers as (
    select id from public.connected_channels
     where provider::text = 'whatsapp' and (id = p_channel.id or metadata ->> 'wabaId' = p_channel.metadata ->> 'wabaId')
  )
  select count(*)::integer from (
    select p.customer_key from public.whatsapp_campaign_people p
     where p.channel_id in (select id from numbers) and p.started_at > now() - interval '24 hours' and p.status in ('sending', 'sent')
    union
    select c.customer_key from public.conversations c join public.messages m on m.conversation_id = c.id
     where c.channel_id in (select id from numbers) and c.last_message_at > now() - interval '24 hours'
       and m.sent_at > now() - interval '24 hours' and m.direction = 'out' and m.status <> 'failed' and m.extra ? 'template'
  ) x;
$$;

create or replace function public.whatsapp_campaign_check_access(p_channel uuid, p_manage boolean default true)
returns public.connected_channels language plpgsql stable security definer set search_path = public as $$
declare v public.connected_channels;
begin
  select * into v from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if v.id is null or not public.can_use_channel(v.id) or not public.crm_allowed(v.workspace_id) then
    raise exception 'You do not have access to this number.' using errcode = '42501';
  end if;
  if p_manage and public.workspace_role(v.workspace_id) not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can send campaigns.' using errcode = '42501';
  end if;
  return v;
end $$;

/* ---------------------------------- who ----------------------------------- */

/**
 * Everyone the filters find, and why someone is left out:
 *   stopped  said no, or wrote stop            us    Meta takes no promotions to the United States
 *   ask      never agreed to promotions (or, for an update, never wrote and never agreed)
 *   rest     got another campaign in the last days
 */
create or replace function public.whatsapp_campaign_audience(p_campaign public.whatsapp_campaigns, p_category text)
returns table (customer_key text, name text, why text)
language sql stable security definer set search_path = public as $$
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
$$;

/** How many people, who is left out, what it costs and how long it takes. */
create or replace function public.whatsapp_campaign_look(p_campaign public.whatsapp_campaigns)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_ch public.connected_channels;
  v_t public.whatsapp_templates;
  v_category text;
  v_out jsonb;
  v_limit integer;
begin
  select * into v_ch from public.connected_channels where id = p_campaign.channel_id;
  select * into v_t from public.whatsapp_templates t where t.id = p_campaign.template_id and t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId';
  -- Before a template is picked: as for a promotion, the strictest.
  v_category := coalesce(v_t.category, 'marketing');
  v_limit := public.whatsapp_day_limit(v_ch);
  with who as materialized (
    select a.customer_key, a.why from public.whatsapp_campaign_audience(p_campaign, v_category) a
  ), starts as (
    -- A price depends on the first digits only, so ask once for each.
    select case when public.whatsapp_is_phone(customer_key) then rpad(left(customer_key, 4), 8, '0') else split_part(customer_key, '.', 1) || '.0' end as sample, count(*) as n
      from who where why is null group by 1
  ), priced as (
    select x.p ->> 'market' as market, x.p ->> 'currency' as currency, (x.p ->> v_category)::numeric as each, sum(s.n) as n
      from starts s cross join lateral (select public.whatsapp_prices(v_ch, s.sample) as p) x group by 1, 2, 3
  )
  select jsonb_build_object(
    'category', v_category,
    'people', (select count(*) from who where why is null),
    'found', (select count(*) from who),
    'out', coalesce((select jsonb_object_agg(why, n) from (select why, count(*) as n from who where why is not null group by why) o), '{}'),
    'cost', coalesce((select sum(n * each) from priced), 0),
    'currency', coalesce((select currency from priced limit 1), public.whatsapp_prices(v_ch, '') ->> 'currency'),
    'markets', coalesce((select jsonb_agg(jsonb_build_object('market', market, 'people', n, 'each', each, 'cost', n * each) order by n desc) from priced), '[]'),
    'limit', v_limit,
    'left', case when v_limit is not null then greatest(0, v_limit - public.whatsapp_day_used(v_ch)) end)
    into v_out;
  return v_out;
end $$;

-- Why it cannot start, in words, or null.
create or replace function public.whatsapp_campaign_no(p_campaign public.whatsapp_campaigns)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_ch public.connected_channels;
  v_t public.whatsapp_templates;
begin
  select * into v_ch from public.connected_channels where id = p_campaign.channel_id;
  if v_ch.status is distinct from 'connected' then return 'This number is not connected. Connect it again on the WhatsApp page.'; end if;
  if p_campaign.template_id is null then return 'Pick a template first.'; end if;
  select * into v_t from public.whatsapp_templates t where t.id = p_campaign.template_id and t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId';
  if v_t.id is null then return 'This template is gone. Pick another one.'; end if;
  if v_t.status <> 'approved' then return 'Meta does not let this template go out right now. Pick another one.'; end if;
  if v_t.category not in ('utility', 'marketing') then return 'This kind of template cannot go to many people.'; end if;
  if v_t.file is null and exists (select 1 from jsonb_array_elements(v_t.components) c
       where upper(c ->> 'type') = 'HEADER' and upper(c ->> 'format') in ('IMAGE', 'VIDEO', 'DOCUMENT')) then
    return 'Sosial does not have the photo or file of this template. Open it under Templates, add the file and save it again.';
  end if;
  return null;
end $$;

/* ------------------------------ making one -------------------------------- */

/** p_draft: any of name, audience, rest_days, template_id, values, start_at, per_hour, from_hour, to_hour. Returns the id. */
create or replace function public.whatsapp_campaign_save(p_channel uuid, p_campaign uuid, p_draft jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_ch public.connected_channels := public.whatsapp_campaign_check_access(p_channel);
  v public.whatsapp_campaigns;
  d jsonb := coalesce(p_draft, '{}');
  k text;
begin
  if p_campaign is null then
    if (select count(*) from public.whatsapp_campaigns where channel_id = v_ch.id and status = 'draft' and not test) >= 50 then
      raise exception 'You have 50 drafts. Delete one first.' using errcode = '22023';
    end if;
    v.id := gen_random_uuid();
    v.name := ''; v.audience := '{}'; v.rest_days := 1; v.values := '{}'; v.from_hour := 9; v.to_hour := 21;
  else
    select * into v from public.whatsapp_campaigns where id = p_campaign and channel_id = v_ch.id and not test for update;
    if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
    if v.status <> 'draft' then raise exception 'This campaign has started, so it cannot be changed.' using errcode = '22023'; end if;
  end if;
  if d ? 'name' then v.name := left(btrim(regexp_replace(coalesce(d ->> 'name', ''), '\s+', ' ', 'g')), 60); end if;
  if d ? 'audience' then
    if jsonb_typeof(d -> 'audience') <> 'object' or length((d -> 'audience')::text) > 4000 then raise exception 'Unknown filter.' using errcode = '22023'; end if;
    foreach k in array array['stage', 'heat', 'tags'] loop
      if d -> 'audience' ? k and jsonb_typeof(d -> 'audience' -> k) <> 'array' then raise exception 'Unknown filter.' using errcode = '22023'; end if;
    end loop;
    if coalesce(d -> 'audience' ->> 'channel', v_ch.id::text) <> v_ch.id::text then
      raise exception 'This group is about another number.' using errcode = '22023';
    end if;
    select coalesce(jsonb_object_agg(key, value), '{}') into v.audience from jsonb_each(d -> 'audience')
     where key in ('stage', 'heat', 'tags', 'promo', 'chat', 'channel') and value not in ('null', '[]', '""');
  end if;
  if d ? 'rest_days' then v.rest_days := greatest(0, least(30, (d ->> 'rest_days')::integer)); end if;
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
  if d ? 'start_at' then
    v.start_at := nullif(d ->> 'start_at', '')::timestamptz;
    if v.start_at > now() + interval '90 days' then raise exception 'Pick a day in the next 90 days.' using errcode = '22023'; end if;
  end if;
  if d ? 'per_hour' then v.per_hour := case when nullif(d ->> 'per_hour', '') is not null then greatest(10, least(10000, (d ->> 'per_hour')::integer)) end; end if;
  if d ? 'from_hour' then v.from_hour := (d ->> 'from_hour')::smallint; end if;
  if d ? 'to_hour' then v.to_hour := (d ->> 'to_hour')::smallint; end if;
  if v.from_hour not between 0 and 23 or v.to_hour not between 1 and 24 or v.from_hour >= v.to_hour then
    raise exception 'The last hour must be later than the first one.' using errcode = '22023';
  end if;
  insert into public.whatsapp_campaigns as c (id, workspace_id, channel_id, name, audience, rest_days, template_id, "values", start_at, per_hour, from_hour, to_hour, created_by)
  values (v.id, v_ch.workspace_id, v_ch.id, v.name, v.audience, v.rest_days, v.template_id, v.values, v.start_at, v.per_hour, v.from_hour, v.to_hour, auth.uid())
  on conflict (id) do update set name = excluded.name, audience = excluded.audience, rest_days = excluded.rest_days, template_id = excluded.template_id,
    "values" = excluded.values, start_at = excluded.start_at, per_hour = excluded.per_hour, from_hour = excluded.from_hour, to_hour = excluded.to_hour, updated_at = now();
  return v.id;
end $$;

create or replace function public.whatsapp_campaign_check(p_campaign uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.whatsapp_campaigns;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign and not test;
  if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id);
  return public.whatsapp_campaign_look(v) || jsonb_build_object('problem', public.whatsapp_campaign_no(v));
end $$;

/** Starts it. p_people and p_cost: what the person saw; more than that never goes out. */
create or replace function public.whatsapp_campaign_go(p_campaign uuid, p_people integer, p_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_t public.whatsapp_templates;
  v_look jsonb;
  v_no text;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign and not test for update;
  if v.id is null then raise exception 'This campaign is gone. Reload the page.' using errcode = '22023'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id);
  if v.status <> 'draft' then raise exception 'This campaign has already started.' using errcode = '22023'; end if;
  if v.name = '' then raise exception 'Give the campaign a name.' using errcode = '22023'; end if;
  v_no := public.whatsapp_campaign_no(v);
  if v_no is not null then raise exception '%', v_no using errcode = '22023'; end if;
  v_look := public.whatsapp_campaign_look(v);
  if (v_look ->> 'people')::integer = 0 then raise exception 'Nobody in this group can get this message.' using errcode = '22023'; end if;
  if (v_look ->> 'people')::integer > coalesce(p_people, 0) or (v_look ->> 'cost')::numeric > coalesce(p_cost, 0) + 0.01 then
    raise exception 'The group or the price changed a moment ago. Look at the new numbers, then send again.' using errcode = '22023';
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
  perform public.whatsapp_campaigns_tick();
end $$;

/** One message to your own phone. Returns an id to ask whatsapp_campaign_get about. */
create or replace function public.whatsapp_campaign_test(p_channel uuid, p_template uuid, p_values jsonb, p_phone text, p_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_ch public.connected_channels := public.whatsapp_campaign_check_access(p_channel);
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v public.whatsapp_campaigns;
  v_t public.whatsapp_templates;
  v_no text;
begin
  if v_phone !~ '^[1-9][0-9]{7,14}$' then raise exception 'Write your phone number with its country code, like +60 12 345 6789.' using errcode = '22023'; end if;
  if v_phone = regexp_replace(coalesce(v_ch.handle, ''), '\D', '', 'g') then raise exception 'This is the number you send from. Use another phone.' using errcode = '22023'; end if;
  if (select count(*) from public.whatsapp_campaigns where channel_id = v_ch.id and test and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'That is enough tests for this hour.' using errcode = '22023';
  end if;
  if length(coalesce(p_values, '{}')::text) > 20000 then raise exception 'These words are too long.' using errcode = '22023'; end if;
  select * into v_t from public.whatsapp_templates where id = p_template;
  v.id := gen_random_uuid(); v.channel_id := v_ch.id; v.template_id := p_template;
  v_no := public.whatsapp_campaign_no(v);
  if v_no is not null then raise exception '%', v_no using errcode = '22023'; end if;
  insert into public.whatsapp_campaigns (id, workspace_id, channel_id, name, status, test, rest_days, template_id, template, "values", from_hour, to_hour, people, next_at, started_at, created_by)
  values (v.id, v_ch.workspace_id, v_ch.id, 'Test', 'sending', true, 0, v_t.id,
          jsonb_build_object('name', v_t.name, 'language', v_t.language, 'category', v_t.category, 'format', v_t.format, 'components', v_t.components, 'file', v_t.file),
          coalesce(p_values, '{}'), 0, 24, 1, now(), now(), auth.uid());
  insert into public.whatsapp_campaign_people (campaign_id, channel_id, customer_key, name) values (v.id, v_ch.id, v_phone, nullif(btrim(left(p_name, 80)), ''));
  perform public.whatsapp_campaigns_tick();
  return v.id;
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
    update public.whatsapp_campaign_people set status = 'skipped', reason = 'You cancelled the campaign.' where campaign_id = v.id and status = 'waiting';
    update public.whatsapp_campaigns set status = 'cancelled', why = null, waits = null, next_at = null, finished_at = now(), updated_at = now() where id = v.id;
  elsif p_what = 'delete' and v.status in ('draft', 'done', 'cancelled') then
    delete from public.whatsapp_campaigns where id = v.id;
  elsif p_what = 'copy' then
    v_new := public.whatsapp_campaign_save(v.channel_id, null, jsonb_build_object(
      'name', left(v.name, 53) || ' (copy)', 'audience', v.audience, 'rest_days', v.rest_days, 'values', v.values,
      'per_hour', v.per_hour, 'from_hour', v.from_hour, 'to_hour', v.to_hour));
    update public.whatsapp_campaigns c set template_id = v.template_id where c.id = v_new;
  else
    raise exception 'This campaign changed a moment ago. Reload the page.' using errcode = '22023';
  end if;
  return v_new;
end $$;

/* --------------------------------- sending -------------------------------- */

create or replace function public.whatsapp_campaign_tell(p_campaign public.whatsapp_campaigns, p_title text, p_body text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_campaign.test then return; end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  select p_campaign.workspace_id, a.user_id, 'whatsapp_campaign', p_title || p_campaign.name, left(p_body, 300), '/crm/whatsapp/campaigns/' || p_campaign.id
    from public.notif_admins(p_campaign.workspace_id) a;
exception when others then
  raise warning 'campaign news failed for %: %', p_campaign.id, sqlerrm;
end $$;

-- Sosial stops it and says why, once.
create or replace function public.whatsapp_campaign_hold(p_campaign uuid, p_why text)
returns void language plpgsql security definer set search_path = public as $$
declare v public.whatsapp_campaigns;
begin
  update public.whatsapp_campaigns set status = 'paused', why = p_why, waits = null, next_at = null, updated_at = now()
   where id = p_campaign and status in ('scheduled', 'sending') returning * into v;
  if v.id is not null then perform public.whatsapp_campaign_tell(v, 'Campaign paused: ', p_why); end if;
end $$;

/**
 * The next people to write to, or none. This is the only place that decides
 * when: the hours, the pace, Meta's daily limit, and a short look at how the
 * first 20 went before the rest follow.
 */
create or replace function public.whatsapp_campaign_next(p_campaign uuid, p_n integer default 40)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_ch public.connected_channels;
  v_t public.whatsapp_templates;
  v_no text;
  v_local timestamp;
  v_room integer;
  v_n integer := greatest(1, least(100, p_n));   -- the worker needs less than six minutes for them
  v_begun integer;
  v_last timestamptz;
  v_people jsonb;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign for update;
  if v.status = 'scheduled' and coalesce(v.start_at, now()) <= now() then
    update public.whatsapp_campaigns set status = 'sending', started_at = now(), updated_at = now() where id = v.id returning * into v;
  end if;
  if v.status is distinct from 'sending' then return '{}'; end if;

  if not exists (select 1 from public.whatsapp_campaign_people where campaign_id = v.id and status = 'waiting') then
    if exists (select 1 from public.whatsapp_campaign_people where campaign_id = v.id and status = 'sending') then
      update public.whatsapp_campaigns set waits = null, next_at = now() + interval '2 minutes' where id = v.id;
      return '{}';
    end if;
    update public.whatsapp_campaigns set status = 'done', waits = null, next_at = null, finished_at = now(), updated_at = now() where id = v.id returning * into v;
    perform public.whatsapp_campaign_tell(v, 'Campaign sent: ', (
      select count(*) filter (where status = 'sent')::text || ' sent' || case when count(*) filter (where status = 'failed') > 0
               then ', ' || count(*) filter (where status = 'failed') || ' not sent' else '' end || '. Open it to see who read it and who replied.'
        from public.whatsapp_campaign_people where campaign_id = v.id));
    return '{}';
  end if;

  select * into v_ch from public.connected_channels where id = v.channel_id;
  v_no := public.whatsapp_campaign_no(v);
  if v_no is null and not public.crm_allowed(v.workspace_id) then v_no := 'Campaigns are part of the Ultimate plan.'; end if;
  if v_no is null then
    select * into v_t from public.whatsapp_templates where id = v.template_id;
    if v_t.category <> v.template ->> 'category' then
      v_no := 'Meta moved this template to another group, so the price is not the one you saw. Cancel this campaign and make a new one.';
    elsif public.whatsapp_template_words(v_t.components) <> public.whatsapp_template_words(v.template -> 'components') then
      v_no := 'The words of this template changed after you started. Cancel this campaign and make a new one.';
    end if;
  end if;
  if v_no is not null then
    if v.test then
      update public.whatsapp_campaign_people set status = 'failed', reason = v_no where campaign_id = v.id and status = 'waiting';
      update public.whatsapp_campaigns set status = 'done', next_at = null, finished_at = now() where id = v.id;
    else
      perform public.whatsapp_campaign_hold(v.id, v_no);
    end if;
    return '{}';
  end if;

  v_local := now() at time zone public.whatsapp_zone(v_ch);
  if extract(hour from v_local) < v.from_hour or extract(hour from v_local) >= v.to_hour then
    update public.whatsapp_campaigns set waits = 'hours',
      next_at = (date_trunc('day', v_local) + make_interval(days => case when extract(hour from v_local) < v.from_hour then 0 else 1 end, hours => v.from_hour)) at time zone public.whatsapp_zone(v_ch)
     where id = v.id;
    return '{}';
  end if;

  select count(*), max(started_at) into v_begun, v_last from public.whatsapp_campaign_people where campaign_id = v.id and started_at is not null;
  if v_begun < 20 then
    v_n := least(v_n, 20 - v_begun);
  elsif v_begun = 20 and v_last > now() - interval '2 minutes' then
    update public.whatsapp_campaigns set waits = 'look', next_at = v_last + interval '2 minutes' where id = v.id;
    return '{}';
  end if;
  if v.per_hour is not null then
    v_room := v.per_hour - (select count(*) from public.whatsapp_campaign_people where campaign_id = v.id and started_at > now() - interval '1 hour')::integer;
    if v_room <= 0 then
      update public.whatsapp_campaigns set waits = 'pace', next_at = now() + interval '5 minutes' where id = v.id;
      return '{}';
    end if;
    v_n := least(v_n, v_room);
  end if;
  if public.whatsapp_day_limit(v_ch) is not null and not v.test then
    -- A little is kept for templates your team sends from a chat.
    v_room := floor(public.whatsapp_day_limit(v_ch) * 0.95)::integer - public.whatsapp_day_used(v_ch);
    if v_room <= 0 then
      update public.whatsapp_campaigns set waits = 'limit', next_at = now() + interval '20 minutes' where id = v.id;
      return '{}';
    end if;
    v_n := least(v_n, v_room);
  end if;

  select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)) into v_people from (
    select id, name from public.whatsapp_campaign_people where campaign_id = v.id and status = 'waiting' order by id limit v_n) x;
  -- Nobody else looks at it while this batch goes out.
  update public.whatsapp_campaigns set waits = null, next_at = now() + interval '6 minutes' where id = v.id;
  return jsonb_build_object('people', v_people, 'channel', v.channel_id, 'category', v_t.category, 'values', v.values, 'file', v_t.file, 'template_id', v_t.id,
    'template', jsonb_build_object('name', v_t.name, 'language', v_t.language, 'format', v_t.format, 'components', v_t.components));
end $$;

/** The worker has time left over or ran out of it: the next minute goes on. */
create or replace function public.whatsapp_campaign_later(p_campaign uuid)
returns void language sql security definer set search_path = public as $$
  update public.whatsapp_campaigns set next_at = now() where id = p_campaign and status = 'sending' and next_at > now() and waits is null;
$$;

/**
 * One person, right before Meta gets the message. Once this said "go" the
 * person never comes up again, whatever happens to the worker.
 */
create or replace function public.whatsapp_campaign_person_start(p_person uuid, p_said jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p public.whatsapp_campaign_people;
  c public.whatsapp_campaigns;
  v_conv uuid;
  v_no text;
begin
  select x.* into c from public.whatsapp_campaigns x join public.whatsapp_campaign_people y on y.campaign_id = x.id where y.id = p_person;
  if c.status is distinct from 'sending' then return '{"halt":true}'; end if;
  select * into p from public.whatsapp_campaign_people where id = p_person for update;
  if p.status is distinct from 'waiting' then return '{}'; end if;

  if not c.test then
    v_no := case
      when exists (select 1 from public.promo_stops s where s.workspace_id = c.workspace_id and s.customer_key = p.customer_key) then 'They said no before their turn came.'
      when c.template ->> 'category' = 'marketing' and not exists (
        select 1 from public.customer_cards k where k.channel_id = p.channel_id and k.customer_key = p.customer_key and k.promo = 'yes') then 'They have not agreed to promotions any more.'
      when c.rest_days > 0 and exists (
        select 1 from public.whatsapp_campaign_people o join public.whatsapp_campaigns oc on oc.id = o.campaign_id
         where o.channel_id = p.channel_id and o.customer_key = p.customer_key and o.campaign_id <> c.id and not oc.test
           and o.status in ('sending', 'sent') and o.started_at > now() - make_interval(days => c.rest_days)) then 'They got another campaign in the meantime.' end;
    if v_no is not null then
      update public.whatsapp_campaign_people set status = 'skipped', reason = v_no where id = p.id;
      return '{}';
    end if;
  end if;

  update public.whatsapp_campaign_people set status = 'sending', started_at = now(), said = p_said, code = null, reason = null where id = p.id;
  -- Only a chat that exists shows it now. Thousands of silent chats would bury
  -- the real ones; for the others it appears when they write (below).
  select id into v_conv from public.conversations where channel_id = p.channel_id and customer_key = p.customer_key and platform = 'whatsapp'
   order by last_message_at desc nulls last limit 1;
  if v_conv is not null then
    insert into public.messages (id, conversation_id, direction, body, attachments, sent_at, status, extra)
    values (p.id, v_conv, 'out', coalesce(p_said ->> 'body', ''), case when jsonb_typeof(p_said -> 'file') = 'object' then jsonb_build_array(p_said -> 'file') else '[]' end,
            now(), 'pending', coalesce(p_said -> 'extra', '{}') || jsonb_build_object('campaign', c.id))
    on conflict (id) do nothing;
  end if;
  return jsonb_build_object(
    'phone', coalesce((select wa_id from public.whatsapp_ids where conversation_id = v_conv and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
                      case when public.whatsapp_is_phone(p.customer_key) then p.customer_key end),
    'user', coalesce((select wa_id from public.whatsapp_ids where conversation_id = v_conv and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
                     case when not public.whatsapp_is_phone(p.customer_key) then p.customer_key end));
end $$;

/**
 * Meta did not deliver it. Some reasons are about the person, some about the
 * whole account: those stop the campaign, and the person waits for their turn
 * again, because nothing reached them.
 */
create or replace function public.whatsapp_campaign_fail(p_person uuid, p_code integer, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare
  p public.whatsapp_campaign_people;
  c public.whatsapp_campaigns;
  v_all integer;
  v_bad integer;
begin
  update public.whatsapp_campaign_people set status = 'failed', code = p_code, reason = coalesce(p_error, 'WhatsApp could not send this.')
   where id = p_person and status in ('sending', 'sent') and delivered_at is null returning * into p;
  if p.id is null then return; end if;
  update public.messages set status = 'failed', delivery = null, error = p.reason where id = p.id and extra ? 'campaign';
  select * into c from public.whatsapp_campaigns where id = p.campaign_id;
  if c.test then return; end if;

  if p_code = 131050 then
    perform public.promo_stop(c.workspace_id, p.customer_key, 'customer', now());
  elsif p_code in (4, 80007, 130429) then
    -- Meta is busy and took nothing. The same people come first in five minutes.
    delete from public.messages where id = p.id and extra ? 'campaign';
    update public.whatsapp_campaign_people set status = case when c.status = 'sending' then 'waiting' else 'failed' end, started_at = null, sent_at = null, external_id = null, said = null where id = p.id;
    update public.whatsapp_campaigns set waits = 'busy', next_at = now() + interval '5 minutes' where id = c.id and status = 'sending';
  elsif p_code in (-2, 0, 3, 10, 190, 368, 131005, 131031, 131037, 131042, 131045, 131048, 131063, 131064, 132001, 132005, 132007, 132015, 132016, 133010) then
    -- login, restriction, card, too many reports, the template itself (-2: its file)
    delete from public.messages where id = p.id and extra ? 'campaign';
    update public.whatsapp_campaign_people set status = 'waiting', started_at = null, sent_at = null, external_id = null, said = null where id = p.id;
    if c.status in ('done', 'cancelled') then
      -- The last ones: the news came after the campaign was closed.
      update public.whatsapp_campaign_people set status = 'failed' where id = p.id;
    end if;
    perform public.whatsapp_campaign_hold(c.id, p.reason);
  elsif coalesce(p_code, -1) not in (131026, 131049, 131066, 130472) then
    select count(*), count(*) filter (where status = 'failed' and coalesce(code, -1) not in (131026, 131049, 131050, 131066, 130472)) into v_all, v_bad
      from public.whatsapp_campaign_people
     where campaign_id = c.id and started_at > greatest(now() - interval '30 minutes', coalesce(c.resumed_at, '-infinity'));
    if v_bad >= 10 and v_bad > v_all * 0.3 then
      perform public.whatsapp_campaign_hold(c.id, 'Too many messages could not be sent. The last reason: ' || p.reason);
    end if;
  end if;
end $$;

create or replace function public.whatsapp_campaign_person_done(p_person uuid, p_external text, p_code integer default null, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
declare p public.whatsapp_campaign_people;
begin
  if p_external is null then
    perform public.whatsapp_campaign_fail(p_person, p_code, p_error);
    return;
  end if;
  update public.whatsapp_campaign_people set status = 'sent', external_id = coalesce(external_id, p_external), sent_at = coalesce(sent_at, now())
   where id = p_person and status in ('sending', 'sent') returning * into p;
  if p.id is null then return; end if;
  update public.messages set status = 'sent', external_id = coalesce(external_id, p_external), delivery = coalesce(delivery, 'sent'), error = null
   where id = p.id and extra ? 'campaign' and status <> 'failed';
  if not (select test from public.whatsapp_campaigns where id = p.campaign_id) then perform public.card_contacted(p.channel_id, p.customer_key); end if;
end $$;

/** A delivery mark from Meta (whatsapp_ingest): sent, delivered, read or failed. */
create or replace function public.whatsapp_campaign_mark(p_channel uuid, r jsonb, p_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare p public.whatsapp_campaign_people;
begin
  if coalesce(r ->> 'ref', '') ~ '^[0-9a-f-]{36}$' then
    select * into p from public.whatsapp_campaign_people where id = (r ->> 'ref')::uuid and channel_id = p_channel for update;
  end if;
  if p.id is null and coalesce(r ->> 'id', '') <> '' then
    select * into p from public.whatsapp_campaign_people where external_id = r ->> 'id' and channel_id = p_channel for update;
  end if;
  -- Someone whose turn comes again gets a new id; news about the old one is over.
  if p.id is null or p.status in ('waiting', 'skipped') or (p.external_id is not null and p.external_id <> r ->> 'id') then return; end if;
  if r ->> 'status' = 'failed' then
    update public.whatsapp_campaign_people set external_id = coalesce(external_id, r ->> 'id') where id = p.id;
    perform public.whatsapp_campaign_fail(p.id, case when r ->> 'code' ~ '^[0-9]{1,8}$' then (r ->> 'code')::integer end, r ->> 'error');
  else
    update public.whatsapp_campaign_people set
      status = 'sent', code = null, reason = null, external_id = coalesce(external_id, r ->> 'id'), sent_at = coalesce(sent_at, p_at),
      delivered_at = case when r ->> 'status' in ('delivered', 'read') then coalesce(delivered_at, p_at) else delivered_at end,
      read_at = case when r ->> 'status' = 'read' then coalesce(read_at, p_at) else read_at end
     where id = p.id;
  end if;
end $$;
select pg_temp.patch('public.whatsapp_ingest(text, jsonb)', $$elsif r ->> 'kind' = 'status' then$$, $$elsif r ->> 'kind' = 'status' then perform public.whatsapp_campaign_mark(ch.id, r, v_at);$$);
-- A campaign never moves a chat to the top of the list.
select pg_temp.patch('public.whatsapp_ingest(text, jsonb)', $$if v_msg.status <> 'sent' then$$, $$if v_msg.status <> 'sent' and not coalesce(v_msg.extra ? 'campaign', false) then$$);

/** Every minute: start what is due, and close what was left open. */
create or replace function public.whatsapp_campaigns_tick()
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.whatsapp_campaigns;
  v_room integer;
begin
  delete from public.whatsapp_campaigns where test and created_at < now() - interval '7 days';
  -- Meta never answered. Sending again could reach someone twice.
  perform public.whatsapp_campaign_fail(p.id, null, 'We could not confirm this was sent, so Sosial did not send it again.')
     from public.whatsapp_campaign_people p where p.status = 'sending' and p.started_at < now() - interval '10 minutes';
  -- Posts must not wait behind a big campaign.
  v_room := 2 - (select count(*) from public.job_queue where kind = 'whatsapp_campaign' and status in ('queued', 'running'))::integer;
  for c in select * from public.whatsapp_campaigns where status in ('scheduled', 'sending') and next_at <= now()
            order by test desc, next_at limit greatest(v_room, 0) for update skip locked loop
    update public.whatsapp_campaigns set next_at = now() + interval '6 minutes' where id = c.id;
    insert into public.job_queue (kind, payload, run_at, idempotency_key)
    values ('whatsapp_campaign', jsonb_build_object('campaign_id', c.id), now(), 'whatsapp_campaign:' || c.id::text || ':' || (extract(epoch from clock_timestamp()) * 1000)::bigint)
    on conflict (idempotency_key) do nothing;
  end loop;
end $$;

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind in (
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars', 'send_push',
  'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment', 'meta_subscribe', 'moderate_comment',
  'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts', 'delete_channel_post', 'send_private_reply', 'start_conversation',
  'sync_mentions', 'zap_daily', 'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post', 'sync_shop_orders',
  'cleanup_files', 'whatsapp_media', 'whatsapp_check', 'whatsapp_campaign')) not valid;
select pg_temp.patch('public.claim_job(text)', $$'learn_bank', 'whatsapp_check'$$, $$'learn_bank', 'whatsapp_check', 'whatsapp_campaign'$$);

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('sosial-whatsapp-campaigns', '* * * * *', 'select public.whatsapp_campaigns_tick()');
  end if;
end $$;

/* ------------------------------- the answers ------------------------------ */

-- A reply within three days, or to the message itself. "Stop" is counted apart.
create or replace function public.whatsapp_campaign_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    update public.whatsapp_campaign_people p set replied_at = coalesce(p.replied_at, new.sent_at), pressed = p.pressed or new.extra ->> 'press' is not null
     where p.id = (
       select x.id from public.whatsapp_campaign_people x join public.conversations c on c.channel_id = x.channel_id and c.customer_key = x.customer_key
        where c.id = new.conversation_id and c.platform = 'whatsapp' and x.status = 'sent' and x.started_at <= new.sent_at + interval '1 minute'
          and (x.external_id = new.extra ->> 'reply_to' or x.started_at > new.sent_at - interval '3 days')
        order by (x.external_id = new.extra ->> 'reply_to') desc nulls last, x.started_at desc limit 1);
  exception when others then
    raise warning 'campaign reply failed for message %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists messages_campaign_reply on public.messages;
create trigger messages_campaign_reply after insert on public.messages
  for each row when (new.direction = 'in' and new.source is distinct from 'import'
                     and not public.is_stop_word(new.body) and new.extra ->> 'press' is distinct from 'promo_stop')
  execute function public.whatsapp_campaign_reply();

create or replace function public.whatsapp_campaign_stop()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    update public.whatsapp_campaign_people p set stopped_at = new.at
     where p.id = (select x.id from public.whatsapp_campaign_people x join public.whatsapp_campaigns c on c.id = x.campaign_id
                    where c.workspace_id = new.workspace_id and x.customer_key = new.customer_key and x.status = 'sent'
                      and x.started_at > new.at - interval '7 days' and x.stopped_at is null
                    order by x.started_at desc limit 1);
  exception when others then
    raise warning 'campaign stop failed: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists promo_stops_campaign on public.promo_stops;
create trigger promo_stops_campaign after insert on public.promo_stops
  for each row when (new.said_by = 'customer') execute function public.whatsapp_campaign_stop();

-- Their first chat starts with what they answer to.
create or replace function public.whatsapp_campaign_into_chat()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.messages (id, conversation_id, external_id, direction, body, attachments, sent_at, status, delivery, extra)
    select p.id, new.id, p.external_id, 'out', coalesce(p.said ->> 'body', ''), case when jsonb_typeof(p.said -> 'file') = 'object' then jsonb_build_array(p.said -> 'file') else '[]' end,
           p.started_at, 'sent', case when p.read_at is not null then 'read' when p.delivered_at is not null then 'delivered' else 'sent' end,
           coalesce(p.said -> 'extra', '{}') || jsonb_build_object('campaign', p.campaign_id)
      from public.whatsapp_campaign_people p
     where p.channel_id = new.channel_id and p.customer_key = new.customer_key and p.status = 'sent' and p.started_at > now() - interval '30 days'
    on conflict do nothing;
  exception when others then
    raise warning 'campaign into chat failed for %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists conversations_campaign on public.conversations;
create trigger conversations_campaign after insert on public.conversations
  for each row when (new.platform = 'whatsapp') execute function public.whatsapp_campaign_into_chat();

-- Someone taken out of the customers leaves the campaigns too: the numbers
-- stay, who it was does not. A new phone number moves along.
create or replace function public.whatsapp_campaign_card()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    delete from public.whatsapp_campaign_people where channel_id = old.channel_id and customer_key = old.customer_key and status = 'waiting';
    update public.whatsapp_campaign_people set customer_key = 'gone:' || id, name = null, said = null
     where channel_id = old.channel_id and customer_key = old.customer_key;
  else
    update public.whatsapp_campaign_people p set customer_key = new.customer_key
     where p.channel_id = old.channel_id and p.customer_key = old.customer_key
       and not exists (select 1 from public.whatsapp_campaign_people o where o.campaign_id = p.campaign_id and o.customer_key = new.customer_key);
  end if;
  return null;
end $$;
drop trigger if exists customer_cards_campaign_gone on public.customer_cards;
create trigger customer_cards_campaign_gone after delete on public.customer_cards for each row execute function public.whatsapp_campaign_card();
drop trigger if exists customer_cards_campaign_key on public.customer_cards;
create trigger customer_cards_campaign_key after update of customer_key on public.customer_cards
  for each row when (old.customer_key is distinct from new.customer_key) execute function public.whatsapp_campaign_card();

-- A campaign is not a person answering: the chat stays on Waiting, and the
-- stats of your team do not count it.
select pg_temp.patch('public.refresh_conversation_reply_state(uuid[])', $$and not coalesce(m.extra ? 'auto', false)) as last_out$$, $$and not coalesce(m.extra ?| array['auto', 'campaign'], false)) as last_out$$);
select pg_temp.patch('public.whatsapp_stats(uuid, integer)', $$and m.source is distinct from 'import' and m.status <> 'pending'$$, $$and m.source is distinct from 'import' and m.status <> 'pending' and not coalesce(m.extra ? 'campaign', false)$$);

/* --------------------------------- results -------------------------------- */

create or replace function public.whatsapp_campaign_numbers(p_campaign uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'waiting', count(*) filter (where status in ('waiting', 'sending')),
    'sent', count(*) filter (where status = 'sent'),
    'delivered', count(*) filter (where delivered_at is not null),
    'read', count(*) filter (where read_at is not null),
    'replied', count(*) filter (where replied_at is not null),
    'pressed', count(*) filter (where pressed),
    'stopped', count(*) filter (where stopped_at is not null),
    'failed', count(*) filter (where status = 'failed'),
    'skipped', count(*) filter (where status = 'skipped'))
    from public.whatsapp_campaign_people where campaign_id = p_campaign;
$$;

create or replace function public.whatsapp_campaign_json(p_campaign public.whatsapp_campaigns)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', p_campaign.id, 'name', p_campaign.name, 'status', p_campaign.status, 'why', p_campaign.why, 'waits', p_campaign.waits,
    'audience', p_campaign.audience, 'restDays', p_campaign.rest_days, 'templateId', p_campaign.template_id, 'values', p_campaign.values,
    'startAt', p_campaign.start_at, 'perHour', p_campaign.per_hour, 'fromHour', p_campaign.from_hour, 'toHour', p_campaign.to_hour,
    'people', p_campaign.people, 'cost', p_campaign.cost, 'currency', p_campaign.currency, 'nextAt', p_campaign.next_at,
    'createdAt', p_campaign.created_at, 'startedAt', p_campaign.started_at, 'finishedAt', p_campaign.finished_at,
    'numbers', public.whatsapp_campaign_numbers(p_campaign.id));
$$;

/** The page of one number: its campaigns, and what can be sent. */
create or replace function public.whatsapp_campaigns_get(p_channel uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_ch public.connected_channels := public.whatsapp_campaign_check_access(p_channel, false);
begin
  return jsonb_build_object(
    'id', v_ch.id, 'name', v_ch.display_name, 'phone', v_ch.handle, 'status', v_ch.status,
    'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'),
    'zone', public.whatsapp_zone(v_ch), 'card', case when jsonb_typeof(v_ch.metadata -> 'waCard') = 'boolean' then v_ch.metadata -> 'waCard' end,
    'limit', public.whatsapp_day_limit(v_ch), 'used', public.whatsapp_day_used(v_ch),
    'prices', public.whatsapp_prices(v_ch, regexp_replace(coalesce(v_ch.handle, ''), '\D', '', 'g')),
    'waiting', (select count(*) from public.whatsapp_templates t where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId' and t.status = 'pending'),
    'templates', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'category', t.category, 'status', t.status,
               'format', t.format, 'components', t.components, 'file', t.file) order by t.name, t.language)
        from public.whatsapp_templates t
       where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId' and t.status = 'approved' and t.category in ('utility', 'marketing')), '[]'),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'rules', g.rules) order by g.created_at) from public.crm_groups g where g.workspace_id = v_ch.workspace_id), '[]'),
    'campaigns', coalesce((
      select jsonb_agg(public.whatsapp_campaign_json(c) order by c.created_at desc)
        from (select * from public.whatsapp_campaigns where channel_id = v_ch.id and not test order by created_at desc limit 100) c), '[]'));
end $$;

create or replace function public.whatsapp_campaign_get(p_campaign uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v public.whatsapp_campaigns;
  v_ch public.connected_channels;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign;
  if v.id is null then return null; end if;
  v_ch := public.whatsapp_campaign_check_access(v.channel_id, false);
  return public.whatsapp_campaign_json(v) || jsonb_build_object(
    'channelId', v.channel_id, 'number', coalesce(v_ch.display_name, v_ch.handle), 'zone', public.whatsapp_zone(v_ch),
    'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'), 'test', v.test,
    'template', v.template, 'out', coalesce(v.left_out, '{}'), 'limit', public.whatsapp_day_limit(v_ch),
    'by', (select nullif(btrim(f.full_name), '') from public.profiles f where f.id = v.created_by),
    -- What Meta counted so far. Until its first count arrives, null.
    'spent', (select jsonb_build_object('cost', sum(u.cost), 'currency', max(u.currency), 'messages', count(*))
                from public.whatsapp_campaign_people p join public.whatsapp_usage u on u.message_id = p.external_id where p.campaign_id = v.id having count(*) > 0),
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('status', r.status, 'code', r.code, 'reason', r.reason, 'people', r.n) order by r.n desc)
                 from (select p.status, p.code, p.reason, count(*) as n from public.whatsapp_campaign_people p
                        where p.campaign_id = v.id and p.status in ('failed', 'skipped') group by 1, 2, 3 order by 4 desc limit 12) r), '[]'),
    -- Deals won within 30 days after someone got it.
    'won', (select jsonb_build_object('deals', count(*), 'value', coalesce(sum(d.value), 0), 'currency', (select s.currency from public.crm_settings s where s.workspace_id = v.workspace_id))
              from public.whatsapp_campaign_people p
              join public.customer_cards k on k.channel_id = p.channel_id and k.customer_key = p.customer_key
              join public.deals d on d.card_id = k.id
              join public.deal_stages g on g.id = d.stage_id and g.kind = 'won'
             where p.campaign_id = v.id and p.status = 'sent' and d.closed_at between p.started_at and p.started_at + interval '30 days'));
end $$;

/** p_show: all, sent, unread, read, replied, noreply, pressed, stopped, failed, skipped, waiting. */
create or replace function public.whatsapp_campaign_people_list(p_campaign uuid, p_show text default 'all', p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.whatsapp_campaigns; v_out jsonb;
begin
  select * into v from public.whatsapp_campaigns where id = p_campaign;
  if v.id is null then return '{"total":0,"rows":[]}'; end if;
  perform public.whatsapp_campaign_check_access(v.channel_id, false);
  with hits as materialized (
    select p.* from public.whatsapp_campaign_people p
     where p.campaign_id = v.id and case p_show
       when 'sent' then p.status = 'sent' when 'unread' then p.delivered_at is not null and p.read_at is null when 'read' then p.read_at is not null
       when 'replied' then p.replied_at is not null when 'noreply' then p.status = 'sent' and p.replied_at is null and p.stopped_at is null
       when 'pressed' then p.pressed when 'stopped' then p.stopped_at is not null
       when 'failed' then p.status = 'failed' when 'skipped' then p.status = 'skipped' when 'waiting' then p.status in ('waiting', 'sending') else true end
  ), page as (
    select h.*, row_number() over (order by coalesce(h.replied_at, h.read_at, h.delivered_at, h.sent_at) desc nulls last, h.id) as n from hits h
     order by n limit greatest(1, least(1000, p_limit)) offset greatest(0, p_offset)
  )
  select jsonb_build_object('total', (select count(*) from hits), 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', g.id, 'name', coalesce(c.participant_name, g.name), 'phone', case when g.customer_key ~ '^[0-9]{5,20}$' then g.customer_key end,
             'status', g.status, 'reason', g.reason, 'sentAt', g.sent_at, 'deliveredAt', g.delivered_at, 'readAt', g.read_at, 'repliedAt', g.replied_at,
             'pressed', g.pressed, 'stoppedAt', g.stopped_at, 'conversationId', c.id, 'cardId', k.id) order by g.n)
      from page g
      left join public.customer_cards k on k.channel_id = g.channel_id and k.customer_key = g.customer_key
      left join lateral (select cv.id, cv.participant_name from public.conversations cv where cv.channel_id = g.channel_id and cv.customer_key = g.customer_key
                          order by cv.last_message_at desc nulls last limit 1) c on true), '[]')) into v_out;
  return v_out;
end $$;

/* --------------------------------- grants --------------------------------- */

revoke execute on function
  public.card_contacted(uuid, text), public.job_contacted(), public.phone_contacted(), public.whatsapp_is_us(text), public.whatsapp_template_words(jsonb),
  public.whatsapp_zone(public.connected_channels), public.whatsapp_day_limit(public.connected_channels), public.whatsapp_day_used(public.connected_channels),
  public.whatsapp_campaign_check_access(uuid, boolean), public.whatsapp_campaign_audience(public.whatsapp_campaigns, text),
  public.whatsapp_campaign_look(public.whatsapp_campaigns), public.whatsapp_campaign_no(public.whatsapp_campaigns),
  public.whatsapp_campaign_save(uuid, uuid, jsonb), public.whatsapp_campaign_check(uuid), public.whatsapp_campaign_go(uuid, integer, numeric),
  public.whatsapp_campaign_test(uuid, uuid, jsonb, text, text), public.whatsapp_campaign_do(uuid, text),
  public.whatsapp_campaign_tell(public.whatsapp_campaigns, text, text), public.whatsapp_campaign_hold(uuid, text), public.whatsapp_campaign_next(uuid, integer),
  public.whatsapp_campaign_later(uuid), public.whatsapp_campaign_person_start(uuid, jsonb), public.whatsapp_campaign_fail(uuid, integer, text),
  public.whatsapp_campaign_person_done(uuid, text, integer, text), public.whatsapp_campaign_mark(uuid, jsonb, timestamptz), public.whatsapp_campaigns_tick(),
  public.whatsapp_campaign_reply(), public.whatsapp_campaign_stop(), public.whatsapp_campaign_into_chat(), public.whatsapp_campaign_card(),
  public.whatsapp_campaign_numbers(uuid), public.whatsapp_campaign_json(public.whatsapp_campaigns), public.whatsapp_campaigns_get(uuid),
  public.whatsapp_campaign_get(uuid), public.whatsapp_campaign_people_list(uuid, text, integer, integer)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_campaign_next(uuid, integer), public.whatsapp_campaign_later(uuid), public.whatsapp_campaign_person_start(uuid, jsonb),
  public.whatsapp_campaign_person_done(uuid, text, integer, text)
  to service_role;
grant execute on function
  public.whatsapp_campaign_save(uuid, uuid, jsonb), public.whatsapp_campaign_check(uuid), public.whatsapp_campaign_go(uuid, integer, numeric),
  public.whatsapp_campaign_test(uuid, uuid, jsonb, text, text), public.whatsapp_campaign_do(uuid, text), public.whatsapp_campaigns_get(uuid),
  public.whatsapp_campaign_get(uuid), public.whatsapp_campaign_people_list(uuid, text, integer, integer)
  to authenticated, service_role;

notify pgrst, 'reload schema';
