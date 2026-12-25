-- p345: numbers follow the channels a teammate has in Team, like chats (p339),
-- comments (p341) and posting (p342). Owners, admins and teammates with all
-- channels see everything as before.

drop policy if exists stats_member_read on public.post_stats;
create policy stats_member_read on public.post_stats
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists channel_stats_member_read on public.channel_stats;
create policy channel_stats_member_read on public.channel_stats
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists channel_stats_history_member_read on public.channel_stats_history;
create policy channel_stats_history_member_read on public.channel_stats_history
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists channel_posts_member_read on public.channel_posts;
create policy channel_posts_member_read on public.channel_posts
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists channel_post_syncs_member_read on public.channel_post_syncs;
create policy channel_post_syncs_member_read on public.channel_post_syncs
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

-- Zap's weekly report adds up every channel, so it needs all of them.
create or replace function public.sees_all_channels(p_workspace uuid)
returns boolean
language sql stable security definer set search_path to 'public' as $function$
  select public.is_workspace_member(p_workspace)
     and public.member_channel_limit(auth.uid(), p_workspace) is null;
$function$;
revoke all on function public.sees_all_channels(uuid) from public, anon;
grant execute on function public.sees_all_channels(uuid) to authenticated, service_role;

drop policy if exists zap_reports_read on public.zap_reports;
create policy zap_reports_read on public.zap_reports
  for select to authenticated using (public.sees_all_channels(workspace_id));

-- Best times to post: only their channels. The streak and grade count the
-- team's posts, which the whole team can see in the calendar.
CREATE OR REPLACE FUNCTION public.posting_insights(p_workspace uuid, p_tz text DEFAULT 'UTC'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  tz text := case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  today date;
  heat jsonb;
  cur int := 0;
  best int := 0;
  a30 int := 0;
  p30 int := 0;
  my_score int := 0;
  pop int := 0;
  below int := 0;
  pct int := null;
  -- null: every channel (p345).
  only_ids uuid[] := public.member_channel_limit(auth.uid(), p_workspace);
begin
  if not is_workspace_member(p_workspace) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  today := (now() at time zone tz)::date;

  with pts as (
    select ps.channel_id, p.sent_at as at,
           coalesce(ps.views, (ps.likes + ps.comments + ps.shares + ps.saves + ps.clicks)::bigint)::numeric as score
      from post_stats ps
      join posts p on p.id = ps.post_id
     where ps.workspace_id = p_workspace
       and (only_ids is null or ps.channel_id = any(only_ids))
       and p.sent_at >= now() - interval '180 days'
    union all
    select cp.channel_id, cp.posted_at,
           coalesce(cp.views, (cp.likes + cp.comments + cp.shares + cp.saves + cp.clicks)::bigint)::numeric
      from channel_posts cp
     where cp.workspace_id = p_workspace
       and (only_ids is null or cp.channel_id = any(only_ids))
       and cp.post_target_id is null
       and cp.posted_at >= now() - interval '180 days'
  ),
  local as (
    select channel_id,
           extract(dow from at at time zone tz)::int as d,
           extract(hour from at at time zone tz)::int as h,
           score
      from pts
  ),
  per_channel as (
    select channel_id as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local group by channel_id, d, h
  ),
  overall as (
    select null::uuid as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local group by d, h
  )
  select coalesce(jsonb_agg(jsonb_build_object('c', c, 'd', d, 'h', h, 'a', a, 'n', n)), '[]'::jsonb)
    into heat
    from (select * from overall union all select * from per_channel) x;

  with days as (
    select distinct (sent_at at time zone tz)::date as d
      from posts
     where workspace_id = p_workspace and status in ('sent', 'partial') and sent_at is not null
  ),
  g as (select d, d - (row_number() over (order by d))::int as grp from days),
  islands as (select count(*)::int as n, max(d) as last_d from g group by grp)
  select coalesce(max(n), 0), coalesce(max(n) filter (where last_d >= today - 1), 0)
    into best, cur
    from islands;

  with w as (
    select workspace_id,
           count(distinct (sent_at at time zone 'UTC')::date)::int as ad,
           count(*)::int as np
      from posts
     where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
     group by workspace_id
  ),
  s as (select workspace_id, ad, np, ad * 10 + least(np, 60) as score from w)
  select coalesce(max(score) filter (where workspace_id = p_workspace), 0),
         coalesce(max(ad) filter (where workspace_id = p_workspace), 0),
         coalesce(max(np) filter (where workspace_id = p_workspace), 0),
         count(*)::int
    into my_score, a30, p30, pop
    from s;

  select count(*)::int into below
    from (
      select ad * 10 + least(np, 60) as score
        from (
          select count(distinct (sent_at at time zone 'UTC')::date)::int as ad, count(*)::int as np
            from posts
           where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
           group by workspace_id
        ) t
    ) u
   where score < my_score;

  if my_score > 0 and pop > 0 then
    pct := round(100.0 * below / pop)::int;
  elsif my_score = 0 then
    pct := 0;
  end if;

  return jsonb_build_object(
    'cells', heat,
    'streak', cur,
    'bestStreak', best,
    'activeDays30', a30,
    'posts30', p30,
    'score', my_score,
    'percentile', pct,
    'population', pop,
    'tz', tz
  );
end $function$
;
CREATE OR REPLACE FUNCTION public.request_analytics_refresh(p_workspace uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m bigint := floor(extract(epoch from now()) / 60);
  n integer := 0;
  only_ids uuid[] := public.member_channel_limit(auth.uid(), p_workspace);
begin
  if p_workspace is null or not is_workspace_member(p_workspace) then
    raise exception 'not_a_member';
  end if;

  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'followers_only', true, 'on_demand', true),
         now(),
         'snapshot:followers:od:' || cc.id::text || ':' || (m / 15)::text
  from connected_channels cc
  where cc.workspace_id = p_workspace
    and (only_ids is null or cc.id = any(only_ids))
    and cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;

  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'on_demand', true),
         now(),
         'snapshot:full:' || cc.id::text || ':' || (m / analytics_interval_minutes(cc.provider::text, true))::text
  from connected_channels cc
  where cc.workspace_id = p_workspace
    and (only_ids is null or cc.id = any(only_ids))
    and cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
  on conflict (idempotency_key) do nothing;

  return n;
end $function$
;
CREATE OR REPLACE FUNCTION public.request_channel_posts_sync(p_channel uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then raise exception 'not_found'; end if;
  if not public.can_use_channel(p_channel) then raise exception 'forbidden'; end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'sync_channel_posts',
    jsonb_build_object('channel_id', p_channel),
    now(),
    'sync_channel_posts:' || p_channel::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  )
  on conflict (idempotency_key) do nothing;
end;
$function$
;
