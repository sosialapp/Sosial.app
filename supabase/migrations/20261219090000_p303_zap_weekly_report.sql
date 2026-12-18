-- P303 · Zap weekly report and performance review (docs/zap-plan.md, Phase 5).
--
-- Once a week (Monday or later in the workspace's timezone) the daily run
-- queues one zap_report job (zap_queue_report) for last week (Monday to Sunday). The job reads
-- zap_week_stats(), asks zap-agent for a short review, saves it with
-- zap_save_report() (which also notifies owners and admins, with a push) and
-- emails it through the zap-report-email edge function.
--
--   zap_week_stats()       the numbers: what Zap did, deals, clicks, reach,
--                          followers, networks, formats, best and weakest posts
--   zap_report_week()      the week a report is due for, or null
--   zap_save_report()      store once per week, notify
--   zap_report_recipients  owners and admins who get the email
--   zap_mark_deal()        a person marks a conversation Zap handled as a deal,
--                          with an optional amount
--
-- Deals: conversations marked as a deal, paid shop orders and form sign-ups
-- on the link page. Nothing is guessed: no mark, no deal.

begin;

-- ------------------------------------------------------------- job kind ---
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars',
  'send_push', 'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment',
  'meta_subscribe', 'moderate_comment', 'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts',
  'delete_channel_post', 'send_private_reply', 'start_conversation', 'sync_mentions', 'zap_daily',
  'cleanup_payg_post', 'deliver_webhook', 'zap_report']::text[]));

-- ---------------------------------------------------------------- table ---
create table if not exists public.zap_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  week_start date not null,
  stats jsonb not null default '{}'::jsonb,
  review jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  unique (workspace_id, week_start)
);
create index if not exists zap_reports_ws_idx on public.zap_reports (workspace_id, week_start desc);

alter table public.zap_reports enable row level security;
drop policy if exists zap_reports_read on public.zap_reports;
create policy zap_reports_read on public.zap_reports
  for select to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.zap_reports from anon;
grant select on public.zap_reports to authenticated;
grant all on public.zap_reports to service_role;

-- ---------------------------------------------------------------- stats ---
create or replace function public.zap_week_stats(p_workspace_id uuid, p_week_start date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz text := public.zap_timezone(p_workspace_id);
  v_from timestamptz := (p_week_start::timestamp at time zone v_tz);
  v_to timestamptz := ((p_week_start + 7)::timestamp at time zone v_tz);
  v_prev_from timestamptz := ((p_week_start - 7)::timestamp at time zone v_tz);
  v_zap jsonb;
  v_deals jsonb;
  v_clicks jsonb;
  v_reach jsonb;
  v_prev jsonb;
  v_followers jsonb;
  v_links_total bigint;
  v_links_prev bigint;
begin
  -- What Zap did.
  select jsonb_build_object(
      'posts_scheduled', count(*) filter (where a.kind = 'post' and a.status = 'done' and a.decided_at >= v_from and a.decided_at < v_to),
      'posts_scheduled_auto', count(*) filter (where a.kind = 'post' and a.status = 'done' and a.auto and a.decided_at >= v_from and a.decided_at < v_to),
      'replies_sent', count(*) filter (where a.kind in ('reply', 'handover') and a.target_kind = 'comment' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'dms_sent', count(*) filter (where a.kind in ('dm', 'reply', 'handover') and a.target_kind = 'message' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'sent_auto', count(*) filter (where a.kind in ('reply', 'dm') and a.auto and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'handovers', count(*) filter (where a.kind = 'handover' and a.created_at >= v_from and a.created_at < v_to),
      'edited', count(*) filter (where a.kind in ('reply', 'dm', 'handover') and a.status = 'done' and a.payload ->> 'edited' = 'true' and a.done_at >= v_from and a.done_at < v_to),
      'dismissed', count(*) filter (where a.status = 'rejected' and a.decided_at >= v_from and a.decided_at < v_to),
      'undone', count(*) filter (where a.status = 'undone' and a.undone_at >= v_from and a.undone_at < v_to),
      'failed', count(*) filter (where a.status = 'failed' and a.created_at >= v_from and a.created_at < v_to),
      'rules_saved', count(*) filter (where a.kind = 'rule' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'waiting_now', count(*) filter (where a.status = 'proposed' and a.kind in ('reply', 'dm', 'handover', 'post', 'rule')))
    into v_zap
    from public.zap_actions a
   where a.workspace_id = p_workspace_id
     and (a.created_at >= v_prev_from or a.status = 'proposed' or a.done_at >= v_from or a.decided_at >= v_from or a.undone_at >= v_from);
  v_zap := v_zap || jsonb_build_object('posts_published', (
    select count(distinct p.id) from public.posts p join public.post_targets t on t.post_id = p.id
     where p.workspace_id = p_workspace_id and p.zap_action_id is not null
       and t.status = 'sent' and t.sent_at >= v_from and t.sent_at < v_to));

  -- Deals: marked by a person, paid shop orders, form sign-ups.
  select jsonb_build_object(
      'marked', (select count(*) from public.zap_actions a
                  where a.workspace_id = p_workspace_id and a.result ? 'deal'
                    and (a.result -> 'deal' ->> 'at')::timestamptz >= v_from and (a.result -> 'deal' ->> 'at')::timestamptz < v_to),
      'marked_value', coalesce((select jsonb_agg(jsonb_build_object('currency', x.cur, 'amount', x.amt) order by x.amt desc) from (
          select upper(a.result -> 'deal' ->> 'currency') as cur, sum((a.result -> 'deal' ->> 'amount')::numeric) as amt
            from public.zap_actions a
           where a.workspace_id = p_workspace_id and a.result ? 'deal'
             and (a.result -> 'deal' ->> 'amount') is not null and (a.result -> 'deal' ->> 'currency') is not null
             and (a.result -> 'deal' ->> 'at')::timestamptz >= v_from and (a.result -> 'deal' ->> 'at')::timestamptz < v_to
           group by 1) x), '[]'::jsonb),
      'orders', (select count(*) from public.link_orders o
                  where o.workspace_id = p_workspace_id and o.status = 'paid' and o.created_at >= v_from and o.created_at < v_to),
      'order_value', coalesce((select jsonb_agg(jsonb_build_object('currency', x.cur, 'amount', x.amt) order by x.amt desc) from (
          select upper(o.currency) as cur, round(sum(o.amount_total)::numeric / 100, 2) as amt
            from public.link_orders o
           where o.workspace_id = p_workspace_id and o.status = 'paid' and o.created_at >= v_from and o.created_at < v_to
           group by 1) x), '[]'::jsonb),
      'signups', (select count(*) from public.link_form_responses f
                   where f.workspace_id = p_workspace_id and f.created_at >= v_from and f.created_at < v_to))
    into v_deals;

  -- Clicks: link pages, and Zap's tracked links (week = total minus last report's total).
  select coalesce(sum(s.clicks), 0) into v_links_total from public.short_links s
   where s.workspace_id = p_workspace_id and s.origin = 'zap';
  select (r.stats -> 'clicks' ->> 'zap_links_total')::bigint into v_links_prev from public.zap_reports r
   where r.workspace_id = p_workspace_id and r.week_start = p_week_start - 7;
  select jsonb_build_object(
      'link_page_views', coalesce(sum(d.views), 0),
      'link_page_clicks', coalesce(sum(d.clicks), 0),
      'zap_links_total', v_links_total,
      'zap_links', case when v_links_prev is null then null else greatest(0, v_links_total - v_links_prev) end)
    into v_clicks
    from public.link_stats_daily d
   where d.workspace_id = p_workspace_id and d.day >= p_week_start and d.day < p_week_start + 7;

  -- Reach of this account's own posts (every post, not only Zap's).
  select jsonb_build_object(
      'posts', count(*),
      'views', coalesce(sum(cp.views), 0),
      'likes', coalesce(sum(cp.likes), 0),
      'comments', coalesce(sum(cp.comments), 0),
      'shares', coalesce(sum(cp.shares), 0),
      'saves', coalesce(sum(cp.saves), 0),
      'engagement', coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0))
    into v_reach
    from public.channel_posts cp
   where cp.workspace_id = p_workspace_id and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to;
  select jsonb_build_object(
      'posts', count(*),
      'views', coalesce(sum(cp.views), 0),
      'engagement', coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0))
    into v_prev
    from public.channel_posts cp
   where cp.workspace_id = p_workspace_id and cp.deleted_at is null and cp.posted_at >= v_prev_from and cp.posted_at < v_from;

  -- Followers: channels with a count at both ends of the week.
  with ends as (
    select h.channel_id,
           (select h2.followers from public.channel_stats_history h2
             where h2.channel_id = h.channel_id and h2.captured_on <= p_week_start - 1
             order by h2.captured_on desc limit 1) as before,
           (select h3.followers from public.channel_stats_history h3
             where h3.channel_id = h.channel_id and h3.captured_on <= p_week_start + 6
             order by h3.captured_on desc limit 1) as now
      from (select distinct channel_id from public.channel_stats_history
             where workspace_id = p_workspace_id and captured_on between p_week_start - 14 and p_week_start + 6) h
  )
  select jsonb_build_object('before', coalesce(sum(before), 0), 'now', coalesce(sum(now), 0),
                            'change', coalesce(sum(now - before), 0), 'channels', count(*))
    into v_followers
    from ends where before is not null and now is not null;

  return jsonb_build_object(
    'week', jsonb_build_object('start', p_week_start, 'end', p_week_start + 6, 'timezone', v_tz),
    'goal', (select s.goals ->> 'main' from public.zap_settings s where s.workspace_id = p_workspace_id),
    'zap', v_zap,
    'deals', v_deals,
    'clicks', v_clicks,
    'reach', v_reach || jsonb_build_object('prev', v_prev, 'followers', v_followers),
    'networks', coalesce((select jsonb_agg(to_jsonb(n) order by n.engagement desc) from (
        select cp.provider, count(*) as posts, coalesce(sum(cp.views), 0) as views,
               coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to
         group by 1) n), '[]'::jsonb),
    -- Formats over 4 weeks, so one post doesn't decide it.
    'formats', coalesce((select jsonb_agg(to_jsonb(f) order by f.avg_engagement desc) from (
        select coalesce(cp.media_kind, 'text') as format, count(*) as posts,
               round(avg(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 1) as avg_engagement,
               round(avg(coalesce(cp.views, 0))) as avg_views
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.deleted_at is null
           and cp.posted_at >= v_to - interval '28 days' and cp.posted_at < v_to - interval '1 day'
         group by 1 having count(*) >= 3) f), '[]'::jsonb),
    'top', coalesce((select jsonb_agg(to_jsonb(t)) from (
        select cp.provider, cp.url, left(regexp_replace(coalesce(cp.body, ''), '\s+', ' ', 'g'), 220) as text,
               coalesce(cp.media_kind, 'text') as format, coalesce(cp.views, 0) as views,
               coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to
         order by 6 desc, 5 desc limit 3) t), '[]'::jsonb),
    'weakest', coalesce((select jsonb_agg(to_jsonb(t)) from (
        select cp.provider, left(regexp_replace(coalesce(cp.body, ''), '\s+', ' ', 'g'), 220) as text,
               coalesce(cp.media_kind, 'text') as format, coalesce(cp.views, 0) as views,
               coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.deleted_at is null and btrim(coalesce(cp.body, '')) <> ''
           and cp.posted_at >= v_to - interval '28 days' and cp.posted_at < v_to - interval '2 days'
         order by 5 asc, 4 asc limit 3) t), '[]'::jsonb)
  );
end;
$$;

-- --------------------------------------------------------------- timing ---
-- Last full week (Monday to Sunday, workspace time) when it has no report yet.
create or replace function public.zap_report_week(p_workspace_id uuid)
returns date
language sql stable security definer set search_path = public as $$
  with w as (
    select (date_trunc('week', now() at time zone public.zap_timezone(p_workspace_id))::date - 7) as start
  )
  select w.start from w
   where not exists (select 1 from public.zap_reports r where r.workspace_id = p_workspace_id and r.week_start = w.start);
$$;

-- Called by the daily run (which already runs at the workspace's own random
-- time): queue last week's report once. Returns the week, or null.
create or replace function public.zap_queue_report(p_workspace_id uuid)
returns date
language plpgsql security definer set search_path = public as $$
declare
  v_week date := public.zap_report_week(p_workspace_id);
begin
  if v_week is null or not public.zap_allowed(p_workspace_id) then return null; end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('zap_report', jsonb_build_object('workspace_id', p_workspace_id, 'week_start', v_week),
          now() + interval '30 seconds', 'zap_report:' || p_workspace_id::text || ':' || v_week::text)
  on conflict (idempotency_key) do nothing;
  return v_week;
end;
$$;

-- ----------------------------------------------------------------- save ---
create or replace function public.zap_save_report(p_workspace_id uuid, p_week_start date, p_stats jsonb, p_review jsonb)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_title text;
  v_body text;
begin
  insert into public.zap_reports (workspace_id, week_start, stats, review)
  values (p_workspace_id, p_week_start, coalesce(p_stats, '{}'::jsonb), coalesce(p_review, '{}'::jsonb))
  on conflict (workspace_id, week_start) do nothing
  returning id into v_id;
  if v_id is null then return null; end if;

  v_title := 'Your Zap week';
  v_body := left(coalesce(nullif(btrim(p_review ->> 'headline'), ''), 'Your weekly report is ready.'), 180);
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  select p_workspace_id, m.user_id, 'zap_report', v_title, v_body, '/zap?tab=report'
    from public.workspace_members m
   where m.workspace_id = p_workspace_id and m.status = 'active' and m.role::text in ('owner', 'admin') and m.user_id is not null;
  return v_id;
end;
$$;

-- Owners and admins with an email, unless the report email is switched off
-- in Zap setup (goals.report_email = false).
create or replace function public.zap_report_recipients(p_report_id uuid)
returns table (email text, first_name text)
language sql stable security definer set search_path = public as $$
  select distinct on (lower(p.email)) p.email::text, nullif(split_part(btrim(coalesce(p.full_name, '')), ' ', 1), '')
    from public.zap_reports r
    join public.workspace_members m on m.workspace_id = r.workspace_id and m.status = 'active' and m.role::text in ('owner', 'admin')
    join public.profiles p on p.id = m.user_id
    left join public.zap_settings s on s.workspace_id = r.workspace_id
   where r.id = p_report_id and coalesce(p.email, '') <> ''
     and coalesce(s.goals ->> 'report_email', 'true') <> 'false'
   order by lower(p.email);
$$;

-- ----------------------------------------------------------------- deals ---
-- Owners and admins mark a conversation Zap handled (sent) as a deal, with an
-- optional amount, or take the mark off. Counted in the week it was marked.
create or replace function public.zap_mark_deal(p_action uuid, p_on boolean, p_amount numeric default null, p_currency text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.zap_actions%rowtype;
  v_cur text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
begin
  if auth.uid() is null then raise exception 'zap: Sign in first.'; end if;
  select * into a from public.zap_actions where id = p_action for update;
  if not found then raise exception 'zap: This was removed. Refresh the page.'; end if;
  if not public.zap_can_manage(a.workspace_id) then raise exception 'zap: Only owners and admins can mark deals.'; end if;
  if not public.zap_enabled(a.workspace_id) then raise exception 'zap: Zap is not on for this workspace.'; end if;
  if a.kind not in ('reply', 'dm', 'handover') or a.status <> 'done' then
    raise exception 'zap: Only a conversation Zap answered can be a deal.';
  end if;
  if not coalesce(p_on, false) then
    update public.zap_actions set result = coalesce(result, '{}'::jsonb) - 'deal' where id = a.id;
    return jsonb_build_object('ok', true, 'deal', null);
  end if;
  if p_amount is not null and (p_amount < 0 or p_amount > 100000000) then raise exception 'zap: That amount looks wrong.'; end if;
  if p_amount is not null and (v_cur is null or v_cur !~ '^[A-Z]{3}$') then raise exception 'zap: Pick a currency for the amount.'; end if;
  update public.zap_actions
     set result = coalesce(result, '{}'::jsonb) || jsonb_build_object('deal', jsonb_strip_nulls(jsonb_build_object(
           'at', now(), 'by', auth.uid(),
           'amount', case when p_amount is null then null else round(p_amount, 2) end,
           'currency', case when p_amount is null then null else v_cur end)))
   where id = a.id;
  return jsonb_build_object('ok', true, 'deal', (select result -> 'deal' from public.zap_actions where id = a.id));
end;
$$;

-- ------------------------------------------------------------------ push ---
drop trigger if exists notif_push on public.notifications;
create trigger notif_push
  after insert on public.notifications
  for each row
  when (new.kind in ('target_sent', 'target_failed', 'channel_expired', 'channel_expiring', 'ticket_reply', 'zap_waiting', 'zap_report'))
  execute function public.notif_queue_push();

-- ---------------------------------------------------------------- grants ---
revoke all on function public.zap_week_stats(uuid, date) from public, anon, authenticated;
revoke all on function public.zap_report_week(uuid) from public, anon, authenticated;
revoke all on function public.zap_queue_report(uuid) from public, anon, authenticated;
revoke all on function public.zap_save_report(uuid, date, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.zap_report_recipients(uuid) from public, anon, authenticated;
revoke all on function public.zap_mark_deal(uuid, boolean, numeric, text) from public, anon;
grant execute on function public.zap_week_stats(uuid, date) to service_role;
grant execute on function public.zap_report_week(uuid) to service_role;
grant execute on function public.zap_queue_report(uuid) to service_role;
grant execute on function public.zap_save_report(uuid, date, jsonb, jsonb) to service_role;
grant execute on function public.zap_report_recipients(uuid) to service_role;
grant execute on function public.zap_mark_deal(uuid, boolean, numeric, text) to authenticated, service_role;

commit;
notify pgrst, 'reload schema';
