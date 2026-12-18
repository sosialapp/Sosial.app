-- P302 · Zap is for the Ultimate plan only (docs/zap-plan.md).
--
-- A workspace gets Zap when it is on the beta list (zap_access) AND its owner
-- is on Ultimate (an active or trialing subscription, or the lifetime deal;
-- self-hosted counts as Ultimate). API-only pay-as-you-go accounts don't get
-- Zap: owner_plan(), not workspace_plan(). Losing Ultimate stops Zap at once:
-- no page or approvals, no daily run, no drafts, no autopilot sends (the
-- worker re-checks zap_worker_settings right before sending), no new tracked
-- links. A reply a person approved in the last 15 seconds still goes. Settings
-- and history are kept, so Zap picks up again after an upgrade.

begin;

create or replace function public.zap_plan_ok(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.owner_plan((select owner_id from public.workspaces where id = p_workspace_id)) = 'ultimate', false);
$$;

create or replace function public.zap_allowed(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.zap_access where workspace_id = p_workspace_id)
     and public.zap_plan_ok(p_workspace_id);
$$;

create or replace function public.zap_enabled(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select (auth.role() = 'service_role' or public.is_workspace_member(p_workspace_id) or public.is_app_admin())
     and public.zap_allowed(p_workspace_id);
$$;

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
   where s.workspace_id = p_workspace_id and s.enabled and not s.paused
     and public.zap_allowed(s.workspace_id);
$$;

CREATE OR REPLACE FUNCTION public.enqueue_zap_daily()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
   where s.enabled and not s.paused and public.zap_allowed(s.workspace_id)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.zap_consume(p_workspace_id uuid, p_kind text, p_request_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_col text;
  v_limit integer;
  v_used integer;
  v_prior text;
begin
  v_col := case p_kind
    when 'post' then 'zap_posts' when 'reply' then 'zap_replies'
    when 'conversation' then 'zap_conversations' when 'dm' then 'zap_dms' end;
  if v_col is null then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Unknown Zap action.');
  end if;
  if p_request_id is null or p_request_id = '' then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Missing request id.');
  end if;
  if not public.zap_allowed(p_workspace_id) then
    return jsonb_build_object('ok', false, 'status', 403, 'message', 'Zap is part of the Ultimate plan.');
  end if;
  select status into v_prior from public.zap_usage_events where request_id = p_request_id;
  if v_prior is not null then
    return jsonb_build_object('ok', v_prior = 'ok', 'idempotent', true);
  end if;
  v_limit := public.workspace_limit(p_workspace_id, v_col)::integer;
  perform pg_advisory_xact_lock(hashtext('zap:' || p_workspace_id::text));
  insert into public.usage_counters (workspace_id, month) values (p_workspace_id, v_month)
    on conflict (workspace_id, month) do nothing;
  execute format('select %I from public.usage_counters where workspace_id = $1 and month = $2', v_col)
    into v_used using p_workspace_id, v_month;
  if v_limit is not null and v_used + 1 > v_limit then
    insert into public.zap_usage_events (request_id, workspace_id, kind, month, status)
      values (p_request_id, p_workspace_id, p_kind, v_month, 'rejected') on conflict do nothing;
    return jsonb_build_object('ok', false, 'status', 402, 'used', v_used, 'limit', v_limit, 'remaining', 0,
      'message', case when v_limit = 0
        then 'Zap is available on paid plans, upgrade to unlock it.'
        else 'Zap has used all of this month''s ' || p_kind || ' actions. They reset on the 1st, or upgrade for more.' end);
  end if;
  execute format('update public.usage_counters set %I = %I + 1, updated_at = now() where workspace_id = $1 and month = $2', v_col, v_col)
    using p_workspace_id, v_month;
  insert into public.zap_usage_events (request_id, workspace_id, kind, month, status)
    values (p_request_id, p_workspace_id, p_kind, v_month, 'ok');
  return jsonb_build_object('ok', true, 'used', v_used + 1, 'limit', v_limit,
    'remaining', case when v_limit is null then null else v_limit - v_used - 1 end);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.zap_status(p_workspace_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_plan text;
  u public.usage_counters%rowtype;
begin
  if not (public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  v_plan := public.workspace_plan(p_workspace_id);
  select * into u from public.usage_counters where workspace_id = p_workspace_id and month = v_month;
  return jsonb_build_object(
    'enabled', public.zap_allowed(p_workspace_id),
    'beta', exists (select 1 from public.zap_access where workspace_id = p_workspace_id),
    'ultimate', public.zap_plan_ok(p_workspace_id),
    'plan', v_plan,
    'month', v_month,
    'limits', jsonb_build_object(
      'posts', public.workspace_limit(p_workspace_id, 'zap_posts'),
      'replies', public.workspace_limit(p_workspace_id, 'zap_replies'),
      'conversations', public.workspace_limit(p_workspace_id, 'zap_conversations'),
      'dms', public.workspace_limit(p_workspace_id, 'zap_dms')
    ),
    'used', jsonb_build_object(
      'posts', coalesce(u.zap_posts, 0),
      'replies', coalesce(u.zap_replies, 0),
      'conversations', coalesce(u.zap_conversations, 0),
      'dms', coalesce(u.zap_dms, 0),
      'cost_micros', coalesce(u.zap_cost_micros, 0)
    ),
    'x', public.x_credit_status(p_workspace_id)
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.zap_tracked_link(p_workspace_id uuid, p_url text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_url text := btrim(coalesce(p_url, ''));
  v_code text;
begin
  if not public.zap_allowed(p_workspace_id) then return null; end if;
  select code into v_code from public.short_links where workspace_id = p_workspace_id and target = v_url and origin = 'zap';
  if v_code is not null then return v_code; end if;
  begin
    insert into public.short_links (workspace_id, target, origin) values (p_workspace_id, v_url, 'zap') returning code into v_code;
  exception
    when unique_violation then
      select code into v_code from public.short_links where workspace_id = p_workspace_id and target = v_url and origin = 'zap';
    when check_violation then
      return null; -- not a web address, already a short link, or the 500 limit
  end;
  return v_code;
end;
$function$
;

revoke all on function public.zap_plan_ok(uuid) from public, anon;
revoke all on function public.zap_allowed(uuid) from public, anon;
revoke all on function public.zap_plan_ok(uuid) from authenticated;
grant execute on function public.zap_plan_ok(uuid) to service_role;
grant execute on function public.zap_allowed(uuid) to service_role;

commit;
notify pgrst, 'reload schema';
