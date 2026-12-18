-- P304 · Zap Phase 6: rollout switch, free preview, approve-first trials,
-- admin numbers (docs/zap-plan.md).
--
--   zap_config            one row. stage 'beta' (only workspaces on the zap_access
--                         list) or 'open' (everyone). plans: which plans include
--                         Zap; Ultimate always does (lifetime, self-hosted).
--                         preview_cap: free intent checks a workspace gets a month.
--   zap_visible()         the workspace may see Zap at all (stage or beta list)
--   zap_plan_ok()         the owner's plan includes Zap (was: Ultimate only, p302)
--   zap_allowed()         visible and plan ok. Every Zap gate (page, worker,
--                         daily run, sends, links) already goes through this.
--   zap_trialing()        the owner's plan is a Stripe trial: Zap runs approve-
--                         first, autopilot waits for the first payment
--   zap_preview_*         visible but not on a plan with Zap: Zap reads incoming
--                         comments and DMs (a cheap intent check, capped a month)
--                         and shows what it would have handled. Nothing is sent.
--   zap_nav()             'on' | 'preview' | 'off' for the menu
--   admin_zap_config / admin_zap_set_config / admin_zap_overview  (app admins)
--
-- Defaults keep today's behaviour exactly: stage 'beta', plans {ultimate}.

begin;

-- --------------------------------------------------------------- config ---
create table if not exists public.zap_config (
  id boolean primary key default true check (id),
  stage text not null default 'beta' check (stage in ('beta', 'open')),
  plans text[] not null default array['ultimate']
    check (plans <@ array['solo', 'team', 'business', 'ultimate'] and 'ultimate' = any (plans)),
  preview_cap integer not null default 30 check (preview_cap between 0 and 500),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
insert into public.zap_config (id) values (true) on conflict (id) do nothing;
alter table public.zap_config enable row level security;
-- No policies: read and written through the functions below.

create or replace function public.zap_conf()
returns public.zap_config
language plpgsql stable security definer set search_path = public as $$
declare c public.zap_config;
begin
  select * into c from public.zap_config where id;
  if not found then
    c := row(true, 'beta', array['ultimate'], 30, now(), null::uuid)::public.zap_config;
  end if;
  return c;
end;
$$;

-- ---------------------------------------------------------------- gates ---
create or replace function public.zap_visible(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select (public.zap_conf()).stage = 'open'
      or exists (select 1 from public.zap_access where workspace_id = p_workspace_id);
$$;

create or replace function public.zap_plan_ok(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    public.owner_plan((select owner_id from public.workspaces where id = p_workspace_id)) = any ((public.zap_conf()).plans),
    false);
$$;

create or replace function public.zap_allowed(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.zap_visible(p_workspace_id) and public.zap_plan_ok(p_workspace_id);
$$;

-- The subscription that gives the owner their plan (same order as
-- owner_plan) is a trial. Self-hosted and lifetime never are.
create or replace function public.zap_trialing(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select not public.is_self_hosted() and coalesce((
    select s.status = 'trialing'
      from public.subscriptions s
      join public.workspaces w on w.id = s.workspace_id
     where w.owner_id = (select owner_id from public.workspaces where id = p_workspace_id)
       and s.plan <> 'free'
       and ((s.status in ('active', 'trialing', 'past_due')
             and (s.current_period_end is null or s.current_period_end > now()))
            or (s.plan = 'ultimate' and s.status = 'lifetime'))
     order by case s.plan when 'ultimate' then 4 when 'business' then 3 when 'team' then 2 when 'solo' then 1 else 0 end desc,
              (s.status = 'trialing') -- an active plan wins over a trial of the same plan
     limit 1), false);
$$;

-- During a trial every 'auto' becomes 'approve': Zap drafts, a person sends.
-- zapSendAllowed re-reads this right before an autopilot send, so a send
-- queued before the trial started is held too.
create or replace function public.zap_worker_settings(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
      'workspace_id', s.workspace_id,
      'autonomy', case when t.trial then replace(s.autonomy::text, '"auto"', '"approve"')::jsonb else s.autonomy end,
      'guardrails', s.guardrails,
      'goals', s.goals,
      'role', s.role,
      'plan', public.workspace_plan(s.workspace_id),
      'trial', t.trial)
    from public.zap_settings s
   cross join lateral (select public.zap_trialing(s.workspace_id) as trial) t
   where s.workspace_id = p_workspace_id and s.enabled and not s.paused
     and public.zap_allowed(s.workspace_id);
$$;

-- -------------------------------------------------------------- preview ---
create table if not exists public.zap_preview_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  channel_id uuid references public.connected_channels (id) on delete set null,
  target_kind text not null check (target_kind in ('comment', 'message')),
  target_id text not null check (char_length(target_id) <= 200),
  provider text check (provider is null or char_length(provider) <= 40),
  author_name text check (author_name is null or char_length(author_name) <= 120),
  preview text check (preview is null or char_length(preview) <= 300),
  intent text check (intent is null or intent in ('question', 'praise', 'complaint', 'buying', 'booking', 'support', 'spam', 'other')),
  cost_micros bigint not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, target_kind, target_id)
);
create index if not exists zap_preview_items_ws_idx on public.zap_preview_items (workspace_id, created_at desc);
alter table public.zap_preview_items enable row level security;
drop policy if exists zap_preview_items_read on public.zap_preview_items;
create policy zap_preview_items_read on public.zap_preview_items for select to authenticated
  using (public.is_workspace_member(workspace_id));

create or replace function public.zap_preview_ok(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.zap_visible(p_workspace_id) and not public.zap_plan_ok(p_workspace_id)
     and (public.zap_conf()).preview_cap > 0;
$$;

-- One incoming comment or DM, if the month's cap allows. Returns the row id
-- to fill in, or null (not in preview, cap reached, already counted).
create or replace function public.zap_preview_claim(
  p_workspace_id uuid, p_kind text, p_target_id text, p_channel_id uuid,
  p_provider text, p_author text, p_preview text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_id uuid;
begin
  if p_kind not in ('comment', 'message') or coalesce(p_target_id, '') = '' then return null; end if;
  if not public.zap_preview_ok(p_workspace_id) then return null; end if;
  perform pg_advisory_xact_lock(hashtext('zap_preview:' || p_workspace_id::text));
  if (select count(*) from public.zap_preview_items
       where workspace_id = p_workspace_id and created_at >= v_start) >= (public.zap_conf()).preview_cap then
    return null;
  end if;
  insert into public.zap_preview_items (workspace_id, channel_id, target_kind, target_id, provider, author_name, preview)
  values (p_workspace_id, p_channel_id, p_kind, left(p_target_id, 200), left(p_provider, 40),
          nullif(left(btrim(coalesce(p_author, '')), 120), ''), nullif(left(btrim(coalesce(p_preview, '')), 300), ''))
  on conflict (workspace_id, target_kind, target_id) do nothing
  returning id into v_id;
  return v_id;
end;
$$;

-- The AI's answer (or nothing, when the call failed: the row then still
-- counts toward the cap, so a broken AI can't run up the bill).
create or replace function public.zap_preview_set(p_id uuid, p_intent text, p_cost_micros bigint)
returns void
language sql security definer set search_path = public as $$
  update public.zap_preview_items
     set intent = case when p_intent in ('question', 'praise', 'complaint', 'buying', 'booking', 'support', 'spam', 'other')
                       then p_intent else 'other' end,
         cost_micros = greatest(0, coalesce(p_cost_micros, 0))
   where id = p_id;
$$;

-- --------------------------------------------------------------- status ---
create or replace function public.zap_nav(p_workspace_id uuid)
returns text
language sql stable security definer set search_path = public as $$
  select case
    when not (public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then 'off'
    when public.zap_allowed(p_workspace_id) then 'on'
    when public.zap_preview_ok(p_workspace_id) then 'preview'
    else 'off' end;
$$;

CREATE OR REPLACE FUNCTION public.zap_status(p_workspace_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_start timestamptz := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  v_plan text;
  v_conf public.zap_config := public.zap_conf();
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
    'visible', public.zap_visible(p_workspace_id),
    'ultimate', public.zap_plan_ok(p_workspace_id),
    'plan_ok', public.zap_plan_ok(p_workspace_id),
    'plans', to_jsonb(v_conf.plans),
    'stage', v_conf.stage,
    'trial', public.zap_trialing(p_workspace_id),
    'preview', public.zap_preview_ok(p_workspace_id),
    'preview_cap', v_conf.preview_cap,
    'preview_used', (select count(*) from public.zap_preview_items where workspace_id = p_workspace_id and created_at >= v_start),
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
$function$;

-- The messages from zap_consume named Ultimate; now it depends on the plans.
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
    return jsonb_build_object('ok', false, 'status', 403, 'message', 'Zap is not part of this plan.');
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
$function$;

-- ---------------------------------------------------------------- admin ---
create or replace function public.admin_zap_config()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c public.zap_config := public.zap_conf();
begin
  if not public.is_app_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  return jsonb_build_object('stage', c.stage, 'plans', to_jsonb(c.plans), 'preview_cap', c.preview_cap,
    'updated_at', c.updated_at, 'beta_count', (select count(*) from public.zap_access));
end;
$$;

create or replace function public.admin_zap_set_config(p_stage text, p_plans text[], p_preview_cap integer)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_plans text[];
begin
  if not public.is_app_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  if p_stage not in ('beta', 'open') then raise exception 'zap: Stage is beta or open.'; end if;
  if p_preview_cap is null or p_preview_cap < 0 or p_preview_cap > 500 then
    raise exception 'zap: The preview cap is 0 to 500 a month.';
  end if;
  select array_agg(distinct p order by p) into v_plans
    from unnest(coalesce(p_plans, '{}'::text[]) || array['ultimate']) p;
  if not (v_plans <@ array['solo', 'team', 'business', 'ultimate']) then
    raise exception 'zap: Plans are solo, team, business and ultimate.';
  end if;
  insert into public.zap_config (id, stage, plans, preview_cap, updated_at, updated_by)
  values (true, p_stage, v_plans, p_preview_cap, now(), auth.uid())
  on conflict (id) do update set stage = excluded.stage, plans = excluded.plans,
    preview_cap = excluded.preview_cap, updated_at = now(), updated_by = auth.uid();
  return public.admin_zap_config();
end;
$$;

-- Per workspace that used Zap or its preview in the last p_days: cost (AI
-- and X), how people decide on drafts, undo rate.
create or replace function public.admin_zap_overview(p_days integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  v_rows jsonb;
begin
  if not public.is_app_admin() then raise exception 'not_admin' using errcode = '42501'; end if;
  with ws as (
    select workspace_id from public.zap_runs where started_at >= v_from
    union select workspace_id from public.zap_actions where created_at >= v_from
    union select workspace_id from public.zap_preview_items where created_at >= v_from
    union select workspace_id from public.zap_access
  ),
  runs as (
    select workspace_id, sum(cost_micros) as ai, count(*) as runs
      from public.zap_runs where started_at >= v_from group by workspace_id
  ),
  acts as (
    select workspace_id,
      count(*) filter (where status = 'proposed') as waiting,
      count(*) filter (where kind in ('reply', 'dm', 'post', 'rule') and decided_by is not null
                         and status in ('approved', 'done', 'failed', 'undone')) as approved,
      count(*) filter (where kind in ('reply', 'dm', 'post', 'rule') and decided_by is not null
                         and status in ('approved', 'done', 'failed', 'undone')
                         and coalesce(payload ->> 'edited', 'false') <> 'true') as approved_as_is,
      count(*) filter (where status = 'rejected') as dismissed,
      count(*) filter (where status = 'done' and auto) as autopilot,
      count(*) filter (where status in ('done', 'undone')) as done,
      count(*) filter (where status = 'undone') as undone,
      count(*) filter (where status = 'failed') as failed,
      count(*) filter (where kind = 'handover') as handovers,
      count(*) filter (where result ? 'deal') as deals
      from public.zap_actions where created_at >= v_from group by workspace_id
  ),
  xs as (
    select workspace_id, -sum(included_micros + topup_micros) as x
      from public.x_credit_ledger where created_at >= v_from and kind in ('spend', 'refund') group by workspace_id
  ),
  pv as (
    select workspace_id, count(*) as items, sum(cost_micros) as cost,
           count(*) filter (where intent in ('buying', 'booking')) as sales
      from public.zap_preview_items where created_at >= v_from group by workspace_id
  )
  select coalesce(jsonb_agg(r order by (r ->> 'ai_micros')::bigint desc nulls last), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'workspace_id', w.id, 'name', w.name, 'owner_email', au.email,
      'plan', public.owner_plan(w.owner_id),
      'state', case when public.zap_allowed(w.id) then 'on' when public.zap_preview_ok(w.id) then 'preview' else 'off' end,
      'beta', exists (select 1 from public.zap_access za where za.workspace_id = w.id),
      'switched_on', coalesce((select s.enabled from public.zap_settings s where s.workspace_id = w.id), false),
      'trial', public.zap_trialing(w.id),
      'ai_micros', coalesce(runs.ai, 0) + coalesce(pv.cost, 0),
      'x_micros', greatest(coalesce(xs.x, 0), 0),
      'runs', coalesce(runs.runs, 0),
      'waiting', coalesce(acts.waiting, 0), 'approved', coalesce(acts.approved, 0),
      'approved_as_is', coalesce(acts.approved_as_is, 0), 'dismissed', coalesce(acts.dismissed, 0),
      'autopilot', coalesce(acts.autopilot, 0), 'done', coalesce(acts.done, 0), 'undone', coalesce(acts.undone, 0),
      'failed', coalesce(acts.failed, 0), 'handovers', coalesce(acts.handovers, 0), 'deals', coalesce(acts.deals, 0),
      'preview_items', coalesce(pv.items, 0), 'preview_sales', coalesce(pv.sales, 0)) as r
    from ws
    join public.workspaces w on w.id = ws.workspace_id
    left join auth.users au on au.id = w.owner_id
    left join runs on runs.workspace_id = w.id
    left join acts on acts.workspace_id = w.id
    left join xs on xs.workspace_id = w.id
    left join pv on pv.workspace_id = w.id
  ) t;
  return jsonb_build_object('days', greatest(1, least(coalesce(p_days, 30), 365)), 'config', public.admin_zap_config(), 'workspaces', v_rows);
end;
$$;

-- --------------------------------------------------------------- grants ---
revoke all on function public.zap_conf() from public, anon, authenticated;
revoke all on function public.zap_visible(uuid) from public, anon, authenticated;
revoke all on function public.zap_trialing(uuid) from public, anon, authenticated;
revoke all on function public.zap_preview_ok(uuid) from public, anon, authenticated;
revoke all on function public.zap_preview_claim(uuid, text, text, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.zap_preview_set(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.zap_nav(uuid) from public, anon;
revoke all on function public.admin_zap_config() from public, anon;
revoke all on function public.admin_zap_set_config(text, text[], integer) from public, anon;
revoke all on function public.admin_zap_overview(integer) from public, anon;
grant execute on function public.zap_conf() to service_role;
grant execute on function public.zap_visible(uuid) to service_role;
grant execute on function public.zap_trialing(uuid) to service_role;
grant execute on function public.zap_preview_ok(uuid) to service_role;
grant execute on function public.zap_preview_claim(uuid, text, text, uuid, text, text, text) to service_role;
grant execute on function public.zap_preview_set(uuid, text, bigint) to service_role;
grant execute on function public.zap_nav(uuid) to authenticated, service_role;
grant execute on function public.admin_zap_config() to authenticated;
grant execute on function public.admin_zap_set_config(text, text[], integer) to authenticated;
grant execute on function public.admin_zap_overview(integer) to authenticated;
-- zap_plan_ok, zap_allowed, zap_worker_settings, zap_status, zap_consume keep
-- the grants from p302 (create or replace keeps them).

commit;
notify pgrst, 'reload schema';
