-- P264 · Zap foundation (docs/zap-plan.md, Phase 1).
--
-- Zap is the AI agent for paid plans. This migration only lays the ground:
-- nothing here acts on any account, and nothing calls these functions yet.
-- Everything is additive (new tables, new columns with defaults), so current
-- posting, replies, AI credits and billing are untouched.
--
--   zap_access         the beta switch. Only workspaces listed here can see or
--                      run Zap; only app admins can add or remove one.
--   zap_settings       per-workspace autonomy, guardrails, goals and role.
--   zap_runs           one row per agent run (trigger, steps, tokens, cost).
--   zap_actions        every action Zap proposes or takes, with its decision,
--                      result and cost: the activity feed and the undo trail.
--   zap_usage_events   idempotency for zap_consume (one charge per request).
--   x_credit_ledger    X API credit: top-ups, spends, refunds, adjustments.
--
-- Limits live in plan_limits next to the others (null = unlimited) and the
-- monthly counts in usage_counters, the same way AI credits work (p205).
-- X credit is kept in micro-dollars of what X bills us (1 USD = 1,000,000),
-- so the ledger always matches the real bill; the app shows it to users as
-- "X posts left" (one plain post = 15,000 micros, see lib/zap/limits.ts).
--
-- X credits are OFF until launch: x_credit_consume exists but nothing calls
-- it yet, so X posting works exactly as before.

begin;

-- ------------------------------------------------------------ beta switch ---
create table if not exists public.zap_access (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  enabled_at timestamptz not null default now(),
  enabled_by uuid references auth.users (id) on delete set null,
  note text check (note is null or char_length(note) <= 300)
);
alter table public.zap_access enable row level security;
drop policy if exists zap_access_read on public.zap_access;
create policy zap_access_read on public.zap_access for select to authenticated
  using (public.is_workspace_member(workspace_id) or public.is_app_admin());
-- No write policies: admin_set_zap_access() is the only way in or out.

-- True when Zap may run for this workspace. Phase 1: the beta list only. At
-- launch this becomes "paid plan or listed". Answers false to anyone who is
-- not a member, an admin or the service role, so it can't probe other teams.
create or replace function public.zap_enabled(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select (auth.role() = 'service_role' or public.is_workspace_member(p_workspace_id) or public.is_app_admin())
     and exists (select 1 from public.zap_access where workspace_id = p_workspace_id);
$$;
revoke all on function public.zap_enabled(uuid) from public, anon;
grant execute on function public.zap_enabled(uuid) to authenticated, service_role;

-- --------------------------------------------------------------- settings ---
create table if not exists public.zap_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  -- Off until the owner finishes setup; Pause All flips paused.
  enabled boolean not null default false,
  paused boolean not null default false,
  -- { "<skill>": { "<channel_id>|*": "off"|"suggest"|"approve"|"auto" } }
  autonomy jsonb not null default '{}'::jsonb,
  -- Max posts a day, quiet hours, banned words, escalation rules...
  guardrails jsonb not null default '{}'::jsonb,
  -- followers | clicks | sales | bookings | custom, per channel or overall
  goals jsonb not null default '{}'::jsonb,
  -- Business type, role template, FAQ, voice profile pointer
  role jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
alter table public.zap_settings enable row level security;
drop policy if exists zap_settings_read on public.zap_settings;
create policy zap_settings_read on public.zap_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Writes go through a settings RPC in Phase 4.

-- ------------------------------------------------------------------- runs ---
create table if not exists public.zap_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  trigger text not null check (trigger in ('comment', 'dm', 'calendar', 'daily', 'weekly', 'manual')),
  status text not null default 'running' check (status in ('running', 'done', 'failed', 'stopped', 'budget')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  steps integer not null default 0,
  tokens_in bigint not null default 0,
  tokens_out bigint not null default 0,
  cost_micros bigint not null default 0,
  error text check (error is null or char_length(error) <= 1000)
);
create index if not exists zap_runs_ws_idx on public.zap_runs (workspace_id, started_at desc);
alter table public.zap_runs enable row level security;
drop policy if exists zap_runs_read on public.zap_runs;
create policy zap_runs_read on public.zap_runs for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------- actions ---
create table if not exists public.zap_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  run_id uuid references public.zap_runs (id) on delete set null,
  skill text not null check (skill in ('conversations', 'posting', 'performance', 'automation', 'report')),
  -- reply, dm, post, schedule, rule, handover...
  kind text not null check (char_length(kind) <= 40),
  channel_id uuid references public.connected_channels (id) on delete set null,
  status text not null default 'proposed'
    check (status in ('proposed', 'approved', 'rejected', 'done', 'failed', 'undone', 'skipped', 'expired')),
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  reason text check (reason is null or char_length(reason) <= 1000),
  cost_micros bigint not null default 0,
  x_micros bigint not null default 0,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users (id) on delete set null,
  done_at timestamptz,
  undone_at timestamptz
);
create index if not exists zap_actions_ws_idx on public.zap_actions (workspace_id, created_at desc);
create index if not exists zap_actions_proposed_idx on public.zap_actions (workspace_id, created_at)
  where status = 'proposed';
alter table public.zap_actions enable row level security;
drop policy if exists zap_actions_read on public.zap_actions;
create policy zap_actions_read on public.zap_actions for select to authenticated
  using (public.is_workspace_member(workspace_id));
-- Approve, reject and undo go through RPCs in Phase 4.

-- ----------------------------------------------------------------- limits ---
alter table public.plan_limits
  add column if not exists zap_posts integer,
  add column if not exists zap_replies integer,
  add column if not exists zap_conversations integer,
  add column if not exists zap_dms integer,
  add column if not exists x_credit_micros bigint;

-- Mirrored in apps/web/src/lib/zap/limits.ts (a unit test compares them).
update public.plan_limits set zap_posts = 0,    zap_replies = 0,     zap_conversations = 0,    zap_dms = 0,    x_credit_micros = 0        where plan = 'free';
update public.plan_limits set zap_posts = 90,   zap_replies = 1500,  zap_conversations = 300,  zap_dms = 200,  x_credit_micros = 3000000  where plan = 'solo';
update public.plan_limits set zap_posts = 450,  zap_replies = 7500,  zap_conversations = 1500, zap_dms = 1000, x_credit_micros = 8000000  where plan = 'team';
update public.plan_limits set zap_posts = 2000, zap_replies = 30000, zap_conversations = 6000, zap_dms = 5000, x_credit_micros = 20000000 where plan = 'business';
update public.plan_limits set zap_posts = null, zap_replies = null,  zap_conversations = null, zap_dms = null, x_credit_micros = null     where plan = 'ultimate';

alter table public.usage_counters
  add column if not exists zap_posts integer not null default 0,
  add column if not exists zap_replies integer not null default 0,
  add column if not exists zap_conversations integer not null default 0,
  add column if not exists zap_dms integer not null default 0,
  add column if not exists zap_tokens_in bigint not null default 0,
  add column if not exists zap_tokens_out bigint not null default 0,
  add column if not exists zap_cost_micros bigint not null default 0;

create table if not exists public.zap_usage_events (
  request_id text primary key check (char_length(request_id) between 1 and 200),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('post', 'reply', 'conversation', 'dm')),
  month text not null,
  status text not null check (status in ('ok', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists zap_usage_events_ws_idx on public.zap_usage_events (workspace_id, month);
alter table public.zap_usage_events enable row level security;
-- No policies: service role only.

-- Charge one Zap action against this month's limit. Service role only (the
-- Zap worker). Idempotent per request id; atomic under concurrency; refuses
-- outright when the workspace is not on the beta list.
create or replace function public.zap_consume(p_workspace_id uuid, p_kind text, p_request_id text)
returns jsonb
language plpgsql security definer set search_path = public as $$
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
  if not exists (select 1 from public.zap_access where workspace_id = p_workspace_id) then
    return jsonb_build_object('ok', false, 'status', 403, 'message', 'Zap is not enabled for this workspace.');
  end if;

  -- Replay a request already seen: never charge twice.
  select status into v_prior from public.zap_usage_events where request_id = p_request_id;
  if v_prior is not null then
    return jsonb_build_object('ok', v_prior = 'ok', 'idempotent', true);
  end if;

  if public.is_self_hosted() then
    v_limit := null;
  else
    execute format('select %I from public.plan_limits where plan = $1', v_col)
      into v_limit using public.workspace_plan(p_workspace_id);
    v_limit := coalesce(v_limit, case when public.workspace_plan(p_workspace_id) = 'ultimate' then null else 0 end);
  end if;

  -- One writer per workspace at a time keeps the count exact.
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
$$;
revoke all on function public.zap_consume(uuid, text, text) from public, anon, authenticated;
grant execute on function public.zap_consume(uuid, text, text) to service_role;

-- ------------------------------------------------------------- X credits ---
-- included_micros draws on the plan's monthly X credit (resets each month);
-- topup_micros is the bought balance (never expires). Spends are negative,
-- top-ups, refunds and admin adjustments positive.
create table if not exists public.x_credit_ledger (
  id bigserial primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('spend', 'topup', 'refund', 'adjust')),
  month text not null,
  included_micros bigint not null default 0,
  topup_micros bigint not null default 0,
  -- spends: what was done (post, link_post, read); top-ups: the payment id
  action text check (action is null or char_length(action) <= 40),
  request_id text unique check (request_id is null or char_length(request_id) <= 200),
  note text check (note is null or char_length(note) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists x_credit_ledger_ws_idx on public.x_credit_ledger (workspace_id, month);
alter table public.x_credit_ledger enable row level security;
drop policy if exists x_credit_ledger_read on public.x_credit_ledger;
create policy x_credit_ledger_read on public.x_credit_ledger for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- The workspace's X credit right now. Null limit = unlimited.
create or replace function public.x_credit_status(p_workspace_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_limit bigint;
  v_used bigint;
  v_topup bigint;
begin
  if not (auth.role() = 'service_role' or public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  if public.is_self_hosted() or public.workspace_plan(p_workspace_id) = 'ultimate' then
    v_limit := null;
  else
    select coalesce(x_credit_micros, 0) into v_limit
      from public.plan_limits where plan = public.workspace_plan(p_workspace_id);
    v_limit := coalesce(v_limit, 0);
  end if;
  select coalesce(-sum(included_micros), 0) into v_used
    from public.x_credit_ledger where workspace_id = p_workspace_id and month = v_month;
  select coalesce(sum(topup_micros), 0) into v_topup
    from public.x_credit_ledger where workspace_id = p_workspace_id;
  return jsonb_build_object(
    'month', v_month,
    'included_limit', v_limit,
    'included_used', v_used,
    'included_left', case when v_limit is null then null else greatest(0, v_limit - v_used) end,
    'topup_left', greatest(0, v_topup),
    'left', case when v_limit is null then null else greatest(0, v_limit - v_used) + greatest(0, v_topup) end
  );
end;
$$;
revoke all on function public.x_credit_status(uuid) from public, anon;
grant execute on function public.x_credit_status(uuid) to authenticated, service_role;

-- Spend X credit for one call: monthly credit first, then the top-up balance.
-- Service role only; idempotent per request id; never goes negative.
create or replace function public.x_credit_consume(p_workspace_id uuid, p_micros bigint, p_action text, p_request_id text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_status jsonb;
  v_inc_left bigint;
  v_top_left bigint;
  v_from_inc bigint;
begin
  if p_micros is null or p_micros <= 0 then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Invalid X credit amount.');
  end if;
  if p_request_id is null or p_request_id = '' then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Missing request id.');
  end if;
  if exists (select 1 from public.x_credit_ledger where request_id = p_request_id) then
    return jsonb_build_object('ok', true, 'idempotent', true);
  end if;

  perform pg_advisory_xact_lock(hashtext('xcredit:' || p_workspace_id::text));
  v_status := public.x_credit_status(p_workspace_id);
  if v_status->'included_limit' = 'null'::jsonb then
    insert into public.x_credit_ledger (workspace_id, kind, month, action, request_id)
      values (p_workspace_id, 'spend', v_month, p_action, p_request_id);
    return jsonb_build_object('ok', true, 'left', null);
  end if;

  v_inc_left := (v_status->>'included_left')::bigint;
  v_top_left := (v_status->>'topup_left')::bigint;
  if v_inc_left + v_top_left < p_micros then
    return jsonb_build_object('ok', false, 'status', 402, 'left', v_inc_left + v_top_left,
      'message', 'Not enough X credit for this. Top up, or wait for the monthly credit on the 1st.');
  end if;

  v_from_inc := least(v_inc_left, p_micros);
  insert into public.x_credit_ledger (workspace_id, kind, month, included_micros, topup_micros, action, request_id)
    values (p_workspace_id, 'spend', v_month, -v_from_inc, -(p_micros - v_from_inc), p_action, p_request_id);
  return jsonb_build_object('ok', true, 'left', v_inc_left + v_top_left - p_micros);
end;
$$;
revoke all on function public.x_credit_consume(uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.x_credit_consume(uuid, bigint, text, text) to service_role;

-- --------------------------------------------------------------- status ---
-- Everything the Zap page needs in one call. Members only.
create or replace function public.zap_status(p_workspace_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_plan text;
  l public.plan_limits%rowtype;
  u public.usage_counters%rowtype;
  v_unlimited boolean;
begin
  if not (public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  v_plan := public.workspace_plan(p_workspace_id);
  select * into l from public.plan_limits where plan = v_plan;
  select * into u from public.usage_counters where workspace_id = p_workspace_id and month = v_month;
  v_unlimited := public.is_self_hosted() or v_plan = 'ultimate';
  return jsonb_build_object(
    'enabled', exists (select 1 from public.zap_access where workspace_id = p_workspace_id),
    'plan', v_plan,
    'month', v_month,
    'limits', jsonb_build_object(
      'posts', case when v_unlimited then null else coalesce(l.zap_posts, 0) end,
      'replies', case when v_unlimited then null else coalesce(l.zap_replies, 0) end,
      'conversations', case when v_unlimited then null else coalesce(l.zap_conversations, 0) end,
      'dms', case when v_unlimited then null else coalesce(l.zap_dms, 0) end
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
$$;
revoke all on function public.zap_status(uuid) from public, anon;
grant execute on function public.zap_status(uuid) to authenticated, service_role;

-- --------------------------------------------------------- admin console ---
create or replace function public.admin_set_zap_access(p_workspace_id uuid, p_on boolean, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  if not exists (select 1 from public.workspaces where id = p_workspace_id) then
    raise exception 'no_workspace' using errcode = 'P0002';
  end if;
  if p_on then
    insert into public.zap_access (workspace_id, enabled_by, note)
      values (p_workspace_id, auth.uid(), nullif(left(coalesce(p_note, ''), 300), ''))
      on conflict (workspace_id) do update set note = excluded.note;
  else
    delete from public.zap_access where workspace_id = p_workspace_id;
  end if;
end;
$$;
revoke all on function public.admin_set_zap_access(uuid, boolean, text) from public, anon;
grant execute on function public.admin_set_zap_access(uuid, boolean, text) to authenticated;

-- Workspaces by owner email or workspace id, each with its Zap state.
-- An empty query lists the workspaces that have Zap on.
create or replace function public.admin_zap_workspaces(p_query text default null)
returns table (
  workspace_id uuid, workspace_name text, owner_email text, plan text,
  zap_on boolean, enabled_at timestamptz, note text
)
language plpgsql stable security definer set search_path = public as $$
declare
  q text := nullif(trim(coalesce(p_query, '')), '');
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return query
    select w.id, w.name, au.email::text, public.workspace_plan(w.id),
      za.workspace_id is not null, za.enabled_at, za.note
    from public.workspaces w
    left join auth.users au on au.id = w.owner_id
    left join public.zap_access za on za.workspace_id = w.id
    where (q is null and za.workspace_id is not null)
       or (q is not null and (au.email ilike '%' || q || '%' or w.id::text = q or w.name ilike '%' || q || '%'))
    order by za.enabled_at desc nulls last, w.created_at desc
    limit 30;
end;
$$;
revoke all on function public.admin_zap_workspaces(text) from public, anon;
grant execute on function public.admin_zap_workspaces(text) to authenticated;

-- Admin top-up or correction of a workspace's X credit (testing, goodwill).
create or replace function public.admin_x_credit_adjust(p_workspace_id uuid, p_micros bigint, p_note text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  if p_micros is null or p_micros = 0 then return; end if;
  insert into public.x_credit_ledger (workspace_id, kind, month, topup_micros, note, created_by)
    values (p_workspace_id, 'adjust', to_char(now() at time zone 'utc', 'YYYY-MM'), p_micros,
            nullif(left(coalesce(p_note, ''), 300), ''), auth.uid());
end;
$$;
revoke all on function public.admin_x_credit_adjust(uuid, bigint, text) from public, anon;
grant execute on function public.admin_x_credit_adjust(uuid, bigint, text) to authenticated;

commit;

notify pgrst, 'reload schema';
