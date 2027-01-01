-- P373 · WhatsApp stats: one number, the last 7, 30 or 90 days.
-- Everything comes from what is already saved. Older chats that were imported
-- do not count, or the first day would look like the busiest one. Days and
-- hours are the business's own (waZone). Safe to run again.

/**
 * now / before  this period, and the same number of days before it
 * full          the number was already in use during all of "before"
 * reply         the middle reply time in seconds: from the first message nobody
 *               answered yet to the first answer by a person. Automatic replies
 *               are not answers.
 */
create or replace function public.whatsapp_stats(p_channel uuid, p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_ch public.connected_channels;
  v_days integer := case when p_days in (7, 30, 90) then p_days else 30 end;
  v_zone text;
  v_today date;
  v_from date;
  v_start timestamptz;
  v_prev timestamptz;
  v_out jsonb;
begin
  select * into v_ch from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if v_ch.id is null or not public.can_use_channel(v_ch.id) or not public.crm_allowed(v_ch.workspace_id) then
    raise exception 'You do not have access to this number.' using errcode = '42501';
  end if;
  v_zone := coalesce((select name from pg_timezone_names where name = v_ch.metadata ->> 'waZone'), 'UTC');
  v_today := (now() at time zone v_zone)::date;
  v_from := v_today - v_days + 1;
  v_start := v_from::timestamp at time zone v_zone;
  v_prev := (v_from - v_days)::timestamp at time zone v_zone;

  with chats as (
    select c.id, c.waiting_since, f.first_at, f.live_at
      from public.conversations c
     cross join lateral (
       select min(m.sent_at) as first_at, min(m.sent_at) filter (where m.source is distinct from 'import') as live_at
         from public.messages m where m.conversation_id = c.id) f
     where c.channel_id = v_ch.id
  ), msg as materialized (
    -- A week more than needed: an answer may belong to a message from before.
    select m.conversation_id, m.direction = 'in' as got, coalesce(m.extra ? 'auto', false) as auto, m.status, m.delivery, m.sent_at,
           m.sent_at >= v_start as cur, m.sent_at at time zone v_zone as local
      from chats c join public.messages m on m.conversation_id = c.id
     where m.sent_at >= v_prev - interval '7 days' and m.source is distinct from 'import' and m.status <> 'pending'
  ), talk as (
    select sent_at, cur, got, lag(got) over o as got_before,
           min(sent_at) filter (where not got) over (partition by conversation_id order by sent_at, got desc rows between 1 following and unbounded following) as answered
      from msg where got or (not auto and status <> 'failed')
    window o as (partition by conversation_id order by sent_at, got desc)
  ), waits as (
    select cur, extract(epoch from answered - sent_at) as secs
      from talk where got and got_before is distinct from true and answered is not null and sent_at >= v_prev
  ), used as (
    select x.at >= v_start as cur, x.kind, x.cost, x.currency, x.at
      from public.whatsapp_usage x where x.phone_id = v_ch.external_id and x.at >= v_prev
  ), money as (
    select coalesce((select currency from used where kind = 'charged' order by at desc limit 1), nullif(v_ch.metadata ->> 'waCurrency', ''), 'USD') as currency
  ), totals as (
    select p.cur, jsonb_build_object(
             'in', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and got),
             'out', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and not got and not auto and status <> 'failed'),
             'auto', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and not got and auto and status <> 'failed'),
             'failed', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and not got and status = 'failed'),
             'delivered', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and not got and status <> 'failed' and delivery in ('delivered', 'read')),
             'read', (select count(*) from msg where cur = p.cur and sent_at >= v_prev and not got and status <> 'failed' and delivery = 'read'),
             'chats', (select count(distinct conversation_id) from msg where cur = p.cur and sent_at >= v_prev and got),
             'fresh', (select count(*) from chats where first_at >= v_prev and (first_at >= v_start) = p.cur),
             'reply', (select round(percentile_cont(0.5) within group (order by secs)) from waits where cur = p.cur),
             'replies', (select count(*) from waits where cur = p.cur),
             'person', (select count(*) from public.whatsapp_auto_log l where l.channel_id = v_ch.id and l.reply = 'person' and l.at >= v_prev and (l.at >= v_start) = p.cur),
             'free', (select count(*) from used where cur = p.cur and kind = 'free_tier'),
             'charged', (select count(*) from used where cur = p.cur and kind = 'charged'),
             'cost', (select coalesce(sum(u.cost), 0) from used u, money where u.cur = p.cur and u.currency = money.currency)
           ) as t
      from (values (true), (false)) p(cur)
  )
  select jsonb_build_object(
    'id', v_ch.id, 'days', v_days, 'zone', v_zone, 'currency', (select currency from money),
    'full', coalesce((select min(live_at) from chats) <= v_prev, false),
    'any', exists (select 1 from chats where live_at is not null),
    'now', (select t from totals where cur), 'before', (select t from totals where not cur),
    'waiting', (select count(*) from chats where waiting_since is not null),
    'oldest', (select min(waiting_since) from chats),
    'list', (select jsonb_agg(jsonb_build_object('day', d.day, 'in', coalesce(s.i, 0), 'out', coalesce(s.o, 0), 'auto', coalesce(s.a, 0)) order by d.day)
               from (select v_from + g as day from generate_series(0, v_days - 1) g) d
               left join (select local::date as day, count(*) filter (where got) as i,
                                 count(*) filter (where not got and not auto and status <> 'failed') as o,
                                 count(*) filter (where not got and auto and status <> 'failed') as a
                            from msg where cur group by 1) s on s.day = d.day),
    'hours', (select jsonb_agg(coalesce(s.n, 0) order by h)
                from generate_series(0, 23) h
                left join (select extract(hour from local)::int as hour, count(*) as n from msg where cur and got group by 1) s on s.hour = h)
  ) into v_out;
  return v_out;
end $$;

revoke execute on function public.whatsapp_stats(uuid, integer) from public, anon, authenticated;
grant execute on function public.whatsapp_stats(uuid, integer) to authenticated, service_role;

notify pgrst, 'reload schema';
