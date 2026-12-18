-- P284 - Unified API abuse protection for Sosial API, PAYG API and MCP.
--
-- Four layers, all shared at the workspace / developer account level:
--   1. Request rate limit for authenticated API and MCP calls, shared by every
--      key in the workspace, with a 60 second window.
--   2. Atomic publish-slot reservation: 25 posts per hour per connected
--      account. Over the cap the worker defers the job to the next window.
--   3. Publish queue protection: max 100 queued targets per channel for PAYG
--      (plan limits still apply to plan workspaces), max 500 per PAYG account,
--      and a 90 day scheduling horizon.
--   4. Social action velocity per connected account: comment replies 60/hour
--      and 600/day, DMs 60/hour and 600/day, comment moderation 120/hour and
--      1200/day.
--
-- Counters live in Postgres so multiple web instances and workers share one
-- budget. No post, comment or DM content is stored in this table.
begin;

-- ----------------------------------------------------------- rate counters ---
create table if not exists public.api_rate_limit_counters (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  bucket text not null,
  scope_id text not null default '',
  window_start timestamptz not null,
  count integer not null default 0 check (count >= 0),
  expires_at timestamptz not null,
  primary key (workspace_id, bucket, scope_id, window_start)
);
create index if not exists api_rate_limit_counters_expires_idx
  on public.api_rate_limit_counters (expires_at);
alter table public.api_rate_limit_counters enable row level security;
revoke all on public.api_rate_limit_counters from public, anon, authenticated;
grant select, insert, update, delete on public.api_rate_limit_counters to service_role;

create or replace function public.api_rate_limit_take(
  p_workspace_id uuid,
  p_bucket text,
  p_scope_id text,
  p_limit integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window_start timestamptz;
  v_reset_at timestamptz;
  v_count integer;
  v_retry integer;
begin
  if p_workspace_id is null or p_bucket is null or btrim(p_bucket) = '' then
    raise exception 'rate_limit_bad_request';
  end if;
  if p_limit is null or p_limit <= 0 then
    raise exception 'rate_limit_bad_limit';
  end if;
  if p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'rate_limit_bad_window';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds);
  v_reset_at := v_window_start + make_interval(secs => p_window_seconds);

  insert into public.api_rate_limit_counters as c
    (workspace_id, bucket, scope_id, window_start, count, expires_at)
  values
    (p_workspace_id, p_bucket, coalesce(p_scope_id, ''), v_window_start, 1, v_reset_at + interval '1 day')
  on conflict (workspace_id, bucket, scope_id, window_start) do update
    set count = c.count + 1,
        expires_at = excluded.expires_at
  returning c.count into v_count;

  -- Best-effort cleanup so the table does not grow forever.
  if random() < 0.01 then
    delete from public.api_rate_limit_counters where expires_at < v_now;
  end if;

  v_retry := greatest(1, ceil(extract(epoch from (v_reset_at - v_now))))::integer;
  return jsonb_build_object(
    'allowed', v_count <= p_limit,
    'limit', p_limit,
    'remaining', greatest(0, p_limit - v_count),
    'count', v_count,
    'reset_at', v_reset_at,
    'retry_after_seconds', v_retry
  );
end $$;
revoke all on function public.api_rate_limit_take(uuid, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.api_rate_limit_take(uuid, text, text, integer, integer) to service_role;

-- Request budget grows with the number of connected accounts in the workspace.
create or replace function public.api_request_limit(p_workspace_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
    when count(*) <= 10 then 120
    when count(*) <= 100 then 600
    when count(*) <= 1000 then 1200
    else 3000
  end
  from public.connected_channels
  where workspace_id = p_workspace_id
    and status = 'connected';
$$;
revoke all on function public.api_request_limit(uuid) from public, anon, authenticated;
grant execute on function public.api_request_limit(uuid) to service_role;

create or replace function public.api_request_rate_take(p_workspace_id uuid)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.api_rate_limit_take(
    p_workspace_id,
    'api_request',
    '',
    public.api_request_limit(p_workspace_id),
    60
  );
$$;
revoke all on function public.api_request_rate_take(uuid) from public, anon, authenticated;
grant execute on function public.api_request_rate_take(uuid) to service_role;

-- ------------------------------------------------ social action velocity ---
create or replace function public.social_action_check(
  p_workspace_id uuid,
  p_channel_id uuid,
  p_action text,
  p_label text,
  p_hourly_limit integer,
  p_daily_limit integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hour jsonb;
  v_day jsonb;
begin
  v_hour := public.api_rate_limit_take(
    p_workspace_id, p_action || ':hour', p_channel_id::text, p_hourly_limit, 3600
  );
  if coalesce((v_hour ->> 'allowed')::boolean, false) is not true then
    raise exception 'rate_limited: Too many % on this account (% per hour). Try again in % seconds.',
      p_label, p_hourly_limit, coalesce((v_hour ->> 'retry_after_seconds')::integer, 60)
      using errcode = 'P0001';
  end if;

  v_day := public.api_rate_limit_take(
    p_workspace_id, p_action || ':day', p_channel_id::text, p_daily_limit, 86400
  );
  if coalesce((v_day ->> 'allowed')::boolean, false) is not true then
    raise exception 'rate_limited: Too many % on this account (% per day). Try again in % seconds.',
      p_label, p_daily_limit, coalesce((v_day ->> 'retry_after_seconds')::integer, 3600)
      using errcode = 'P0001';
  end if;
end $$;
revoke all on function public.social_action_check(uuid, uuid, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.social_action_check(uuid, uuid, text, text, integer, integer) to service_role;

-- --------------------------------------------- publish hourly reservation ---
alter table public.provider_daily_limits
  add column if not exists max_per_hour integer not null default 25;
alter table public.provider_daily_limits
  drop constraint if exists provider_daily_limits_max_per_hour_check;
alter table public.provider_daily_limits
  add constraint provider_daily_limits_max_per_hour_check check (max_per_hour > 0);

create or replace function public.provider_hourly_limit(p_provider provider_key)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select max_per_hour from public.provider_daily_limits where provider = p_provider),
    25
  );
$$;
revoke all on function public.provider_hourly_limit(provider_key) from public, anon;
grant execute on function public.provider_hourly_limit(provider_key) to authenticated, service_role;

-- Before publishing, reserve one slot in the channel's rolling hourly window.
-- The counter is atomic, so concurrent workers cannot exceed the cap.
create or replace function public.claim_publish_slot(p_target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_channel uuid;
  v_provider provider_key;
  v_ws uuid;
  v_limit integer;
begin
  select pt.channel_id, pt.provider, p.workspace_id
    into v_channel, v_provider, v_ws
  from public.post_targets pt
  join public.posts p on p.id = pt.post_id
  where pt.id = p_target_id;
  if v_channel is null then
    return jsonb_build_object('allowed', true);
  end if;
  v_limit := public.provider_hourly_limit(v_provider);
  return public.api_rate_limit_take(v_ws, 'publish_hour', v_channel::text, v_limit, 3600);
end $$;
revoke all on function public.claim_publish_slot(uuid) from public, anon, authenticated;
grant execute on function public.claim_publish_slot(uuid) to service_role;

-- ----------------------------------------- publish queue safety trigger ---
create or replace function public.enforce_publish_queue_safety()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
  v_is_payg boolean;
  v_channel_limit integer := 100;
  v_plan_limit integer;
  v_count integer;
begin
  if new.status not in ('queued', 'needs_approval', 'publishing') then
    return new;
  end if;

  if new.scheduled_at is not null and new.scheduled_at > now() + interval '90 days' then
    if tg_op = 'INSERT' then
      raise exception 'POST_LIMIT: Posts can be scheduled at most 90 days ahead.'
        using errcode = 'P0001';
    elsif new.scheduled_at is distinct from old.scheduled_at then
      raise exception 'POST_LIMIT: Posts can be scheduled at most 90 days ahead.'
        using errcode = 'P0001';
    end if;
  end if;

  select p.workspace_id, w.is_payg
    into v_ws, v_is_payg
  from public.posts p
  join public.workspaces w on w.id = p.workspace_id
  where p.id = new.post_id;
  v_is_payg := coalesce(v_is_payg, false);

  if not v_is_payg then
    select scheduled_posts_per_channel
      into v_plan_limit
    from public.plan_limits
    where plan = public.workspace_plan(v_ws);
    v_channel_limit := greatest(100, coalesce(v_plan_limit, 100));
  end if;

  select count(*)
    into v_count
  from public.post_targets
  where channel_id = new.channel_id
    and id <> new.id
    and status in ('queued', 'needs_approval', 'publishing');
  if v_count >= v_channel_limit then
    raise exception 'POST_LIMIT: This channel already has % queued posts. Wait for some to publish or remove one.',
      v_channel_limit
      using errcode = 'P0001';
  end if;

  if v_is_payg then
    select count(*)
      into v_count
    from public.post_targets pt
    join public.posts p on p.id = pt.post_id
    where p.workspace_id = v_ws
      and pt.id <> new.id
      and pt.status in ('queued', 'needs_approval', 'publishing');
    if v_count >= 500 then
      raise exception 'POST_LIMIT: This PAYG account already has 500 queued posts. Wait for some to publish or remove one.'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end $$;
revoke all on function public.enforce_publish_queue_safety() from public, anon, authenticated;

drop trigger if exists post_targets_queue_safety on public.post_targets;
create trigger post_targets_queue_safety
  before insert or update on public.post_targets
  for each row execute function public.enforce_publish_queue_safety();

-- ----------------------------------------- social action enqueue guards ---
-- Clean up older overloads so PostgREST has one callable signature per action.
drop function if exists public.enqueue_send_message(uuid, uuid, text);
drop function if exists public.enqueue_send_message(uuid, uuid, text, boolean);
drop function if exists public.enqueue_reply_comment(uuid, uuid, text);
drop function if exists public.enqueue_reply_comment(uuid, uuid, text, boolean);
drop function if exists public.request_private_reply(uuid, text);
drop function if exists public.request_private_reply(uuid, text, boolean);
drop function if exists public.request_start_conversation(uuid, text, text);
drop function if exists public.request_start_conversation(uuid, text, text, boolean);
drop function if exists public.enqueue_moderate_comment(uuid, uuid, boolean);

create or replace function public.enqueue_send_message(
  p_channel uuid,
  p_conversation uuid,
  p_text text,
  p_api_payg boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(v_ws, p_channel, 'social_dm', 'direct messages', 60, 600);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_message',
    jsonb_build_object(
      'channel_id', p_channel,
      'conversation_id', p_conversation,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'send_message:' || gen_random_uuid()::text
  );
end $$;
revoke all on function public.enqueue_send_message(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.enqueue_send_message(uuid, uuid, text, boolean) to service_role;

create or replace function public.enqueue_reply_comment(
  p_channel uuid,
  p_comment uuid,
  p_text text,
  p_api_payg boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(v_ws, p_channel, 'social_comment_reply', 'comment replies', 60, 600);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'reply_comment',
    jsonb_build_object(
      'channel_id', p_channel,
      'comment_id', p_comment,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'reply_comment:' || gen_random_uuid()::text
  );
end $$;
revoke all on function public.enqueue_reply_comment(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.enqueue_reply_comment(uuid, uuid, text, boolean) to service_role;

create or replace function public.request_private_reply(
  p_comment uuid,
  p_text text,
  p_api_payg boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c record;
  v_status text;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  select id, workspace_id, channel_id, platform, is_own, private_reply_at
    into c from public.comments where id = p_comment;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(c.workspace_id);
  if c.is_own then raise exception 'own_comment'; end if;
  if not (c.platform in ('facebook', 'instagram', 'bluesky', 'mastodon', 'telegram', 'vk')
          or (c.platform = 'x' and public.x_inbox_enabled())) then
    raise exception 'unsupported';
  end if;
  if c.private_reply_at is not null and c.platform in ('facebook', 'instagram') then
    raise exception 'already_sent';
  end if;
  select status into v_status from public.connected_channels where id = c.channel_id;
  if v_status is distinct from 'connected' then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(c.workspace_id, c.channel_id, 'social_dm', 'direct messages', 60, 600);

  update public.comments
     set private_reply_requested_at = now(), private_reply_error = null
   where id = c.id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_private_reply',
    jsonb_build_object(
      'comment_id', c.id,
      'channel_id', c.channel_id,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'send_private_reply:' || gen_random_uuid()::text
  );
end $$;
revoke all on function public.request_private_reply(uuid, text, boolean) from public, anon;
grant execute on function public.request_private_reply(uuid, text, boolean) to authenticated, service_role;

create or replace function public.request_start_conversation(
  p_channel uuid,
  p_recipient text,
  p_text text,
  p_api_payg boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  ch record;
  v_id uuid;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  if p_recipient is null or length(btrim(p_recipient)) = 0 or length(btrim(p_recipient)) > 200 then
    raise exception 'invalid_recipient';
  end if;
  select id, workspace_id, provider, status into ch from public.connected_channels where id = p_channel;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(ch.workspace_id);
  if not (ch.provider in ('bluesky', 'mastodon', 'telegram', 'vk')
          or (ch.provider = 'x' and public.x_inbox_enabled())) then
    raise exception 'unsupported';
  end if;
  if ch.status is distinct from 'connected' then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(ch.workspace_id, ch.id, 'social_dm', 'direct messages', 60, 600);

  insert into public.direct_message_requests (workspace_id, channel_id, recipient, body, created_by)
  values (ch.workspace_id, ch.id, btrim(p_recipient), btrim(p_text), auth.uid())
  returning id into v_id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'start_conversation',
    jsonb_build_object(
      'request_id', v_id,
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'start_conversation:' || v_id::text
  );
  return v_id;
end $$;
revoke all on function public.request_start_conversation(uuid, text, text, boolean) from public, anon;
grant execute on function public.request_start_conversation(uuid, text, text, boolean) to authenticated, service_role;

create or replace function public.enqueue_moderate_comment(
  p_channel uuid,
  p_comment uuid,
  p_hide boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(v_ws, p_channel, 'social_moderation', 'comment moderation actions', 120, 1200);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'moderate_comment',
    jsonb_build_object(
      'channel_id', p_channel,
      'comment_id', p_comment,
      'hide', coalesce(p_hide, true)
    ),
    now(),
    'moderate_comment:' || gen_random_uuid()::text
  );
end $$;
revoke all on function public.enqueue_moderate_comment(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.enqueue_moderate_comment(uuid, uuid, boolean) to service_role;

commit;
notify pgrst, 'reload schema';
