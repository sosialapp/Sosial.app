-- P265 · Zap engine, suggest only (docs/zap-plan.md, Phase 2).
--
-- The worker's auto_reply job (one per new comment or DM, p115) now asks
-- zap_worker_settings() whether Zap handles the message; when it does, the
-- decision is written to zap_actions as a proposal. Nothing here sends
-- anything: Phase 2 has no send path at all.
--
--   zap_actions.target_*   which comment or DM a proposal answers; unique, so
--                          a retried job never proposes twice
--   zap_runs.summary       what a run found (the daily check-up)
--   zap_worker_settings()  the worker's one gate: null unless the workspace is
--                          on the beta list, Zap is on and not paused
--   enqueue_zap_daily()    pg_cron, every 15 minutes: one zap_daily job per
--                          workspace per day at its own random time
--   zap_daily_checkup()    empty calendar days ahead, items waiting for a person
--
-- Workspaces without Zap: unaffected (no settings row means null, and the
-- worker carries on exactly as before).

begin;

-- ----------------------------------------------------------- actions/runs ---
alter table public.zap_actions
  add column if not exists target_kind text check (target_kind is null or target_kind in ('comment', 'message')),
  add column if not exists target_id uuid,
  add column if not exists author_key text check (author_key is null or char_length(author_key) <= 300),
  add column if not exists intent text check (intent is null or intent in
    ('question', 'praise', 'complaint', 'buying', 'booking', 'support', 'spam', 'other'));
-- Not partial: PostgREST's on_conflict needs a plain unique index. Rows with
-- no target (posts, reports) have nulls here, and nulls never collide.
create unique index if not exists zap_actions_target_uniq on public.zap_actions (target_kind, target_id);
create index if not exists zap_actions_person_idx on public.zap_actions (workspace_id, author_key, created_at desc)
  where author_key is not null;

-- 'thinking': claimed, the AI is working on it (a crashed run leaves it here,
-- and the target is never proposed twice).
alter table public.zap_actions drop constraint if exists zap_actions_status_check;
alter table public.zap_actions add constraint zap_actions_status_check check (status in
  ('thinking', 'proposed', 'approved', 'rejected', 'done', 'failed', 'undone', 'skipped', 'expired'));

alter table public.zap_runs
  add column if not exists summary jsonb not null default '{}'::jsonb;

-- ----------------------------------------------------------- usage ---
-- Give back a Zap action that was charged but produced nothing (the AI
-- failed). Only the request that charged may refund; service role only.
create or replace function public.zap_refund(p_request_id text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  e public.zap_usage_events%rowtype;
  v_col text;
begin
  select * into e from public.zap_usage_events where request_id = p_request_id for update;
  if e.request_id is null or e.status <> 'ok' then
    return false;
  end if;
  v_col := case e.kind
    when 'post' then 'zap_posts' when 'reply' then 'zap_replies'
    when 'conversation' then 'zap_conversations' when 'dm' then 'zap_dms' end;
  execute format('update public.usage_counters set %I = greatest(0, %I - 1), updated_at = now() where workspace_id = $1 and month = $2', v_col, v_col)
    using e.workspace_id, e.month;
  -- Gone, so the same request can be charged again on a retry.
  delete from public.zap_usage_events where request_id = p_request_id;
  return true;
end;
$$;
revoke all on function public.zap_refund(text) from public, anon, authenticated;
grant execute on function public.zap_refund(text) to service_role;

-- Add a run's AI tokens and estimated cost to this month's counters.
create or replace function public.zap_record_cost(p_workspace_id uuid, p_tokens_in bigint, p_tokens_out bigint, p_cost_micros bigint)
returns void
language sql security definer set search_path = public as $$
  insert into public.usage_counters (workspace_id, month, zap_tokens_in, zap_tokens_out, zap_cost_micros)
  values (p_workspace_id, to_char(now() at time zone 'utc', 'YYYY-MM'),
          greatest(0, p_tokens_in), greatest(0, p_tokens_out), greatest(0, p_cost_micros))
  on conflict (workspace_id, month) do update set
    zap_tokens_in = public.usage_counters.zap_tokens_in + greatest(0, excluded.zap_tokens_in),
    zap_tokens_out = public.usage_counters.zap_tokens_out + greatest(0, excluded.zap_tokens_out),
    zap_cost_micros = public.usage_counters.zap_cost_micros + greatest(0, excluded.zap_cost_micros),
    updated_at = now();
$$;
revoke all on function public.zap_record_cost(uuid, bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function public.zap_record_cost(uuid, bigint, bigint, bigint) to service_role;

-- ------------------------------------------------------------ job kinds ---
-- The live list (22 kinds) plus zap_daily.
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite',
  'sync_avatars', 'send_push', 'delete_post_target', 'sync_inbox', 'sync_comments',
  'send_message', 'reply_comment', 'meta_subscribe', 'moderate_comment', 'auto_reply',
  'push_user', 'learn_bank', 'sync_channel_posts', 'delete_channel_post', 'send_private_reply',
  'start_conversation', 'sync_mentions',
  'zap_daily'
]::text[]));

-- ----------------------------------------------------------- the gate ---
-- Settings for the worker, or null when Zap must not run for this workspace.
create or replace function public.zap_worker_settings(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
      'workspace_id', s.workspace_id,
      'autonomy', s.autonomy,
      'guardrails', s.guardrails,
      'goals', s.goals,
      'role', s.role,
      'plan', public.workspace_plan(s.workspace_id))
    from public.zap_settings s
    join public.zap_access a on a.workspace_id = s.workspace_id
   where s.workspace_id = p_workspace_id and s.enabled and not s.paused;
$$;
revoke all on function public.zap_worker_settings(uuid) from public, anon, authenticated;
grant execute on function public.zap_worker_settings(uuid) to service_role;

-- ------------------------------------------------------------ daily run ---
-- Seconds after midnight UTC for this workspace on this day: random but
-- stable, so each workspace runs once a day at its own time.
create or replace function public.zap_daily_slot(p_workspace_id uuid, p_day date)
returns timestamptz
language sql stable as $$
  select (p_day::timestamp at time zone 'utc')
       + make_interval(secs => (abs(hashtext(p_workspace_id::text || ':' || p_day::text)::bigint) % 86400)::double precision);
$$;

create or replace function public.enqueue_zap_daily()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_n integer;
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'zap_daily',
         jsonb_build_object('workspace_id', s.workspace_id, 'day', v_day),
         greatest(now(), public.zap_daily_slot(s.workspace_id, v_day)),
         'zap_daily:' || s.workspace_id::text || ':' || v_day::text
    from public.zap_settings s
    join public.zap_access a on a.workspace_id = s.workspace_id
   where s.enabled and not s.paused
  on conflict (idempotency_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.enqueue_zap_daily() from public, anon, authenticated;
grant execute on function public.enqueue_zap_daily() to service_role;

-- What the daily run looks at: days in the next week with nothing scheduled,
-- and comments or DMs left for a person.
create or replace function public.zap_daily_checkup(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with days as (
    select (now() at time zone 'utc')::date + i as day from generate_series(1, 7) i
  ), busy as (
    select distinct (p.scheduled_at at time zone 'utc')::date as day
      from public.posts p
     where p.workspace_id = p_workspace_id
       and p.status in ('approval', 'queued', 'publishing', 'sent', 'partial')
       and p.scheduled_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
       and p.scheduled_at < (date_trunc('day', now() at time zone 'utc') + interval '8 days') at time zone 'utc'
  )
  select jsonb_build_object(
    'empty_days', coalesce((select jsonb_agg(d.day order by d.day) from days d where d.day not in (select day from busy)), '[]'::jsonb),
    'waiting_for_person',
      (select count(*) from public.zap_actions z
        where z.workspace_id = p_workspace_id and z.kind = 'handover' and z.status = 'proposed'
          and z.created_at > now() - interval '7 days')
    + (select count(*) from public.ai_reply_drafts d
        where d.workspace_id = p_workspace_id and d.status = 'needs_human'
          and d.created_at > now() - interval '7 days'),
    'proposals_waiting',
      (select count(*) from public.zap_actions z
        where z.workspace_id = p_workspace_id and z.status = 'proposed' and z.kind <> 'handover')
  );
$$;
revoke all on function public.zap_daily_checkup(uuid) from public, anon, authenticated;
grant execute on function public.zap_daily_checkup(uuid) to service_role;

-- Every 15 minutes: cheap (an insert that does nothing once today's job exists).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'sosial-zap-daily') then
    perform cron.unschedule('sosial-zap-daily');
  end if;
  perform cron.schedule('sosial-zap-daily', '*/15 * * * *', 'select public.enqueue_zap_daily()');
end $$;

commit;

notify pgrst, 'reload schema';
