-- P324: optional tighter free plan (only matters with paid plans on,
-- SOSIAL_SELF_HOSTED=0). Off by default: nothing changes until you add a rule.
--
-- With a rule in place, accounts created after its starts_at, while they are
-- on Free, get:
--   * posts_per_month published posts a calendar month (UTC). A post counts
--     once however many channels it goes to, and a thread counts once.
--   * basic analytics only, and no AI threads or per-channel adapting. The app
--     and the AI functions read free_plan_status / free_rules_apply for those.
-- Trials, paid plans and self-hosted mode are never touched.
--
-- To switch it on for new accounts: insert into public.free_plan_rules (id) values (true);
-- To include everybody: update public.free_plan_rules set starts_at = '-infinity';
-- To switch it off: delete from public.free_plan_rules;
begin;

create table if not exists public.free_plan_rules (
  id boolean primary key default true check (id),
  starts_at timestamptz not null default now(),
  posts_per_month integer not null default 20 check (posts_per_month > 0)
);
alter table public.free_plan_rules enable row level security;
revoke all on public.free_plan_rules from public, anon, authenticated;
grant select, insert, update, delete on public.free_plan_rules to service_role;

-- One row per post that went out, so deleting a post does not give its slot back.
create table if not exists public.post_month_usage (
  owner_id uuid not null references auth.users (id) on delete cascade,
  month text not null,
  post_key uuid not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, month, post_key)
);
alter table public.post_month_usage enable row level security;
revoke all on public.post_month_usage from public, anon, authenticated;
grant select, insert, update, delete on public.post_month_usage to service_role;

create or replace function public.usage_month_of(p_at timestamptz)
returns text
language sql
immutable
set search_path to 'public'
as $function$
  select to_char(p_at at time zone 'UTC', 'YYYY-MM');
$function$;

-- Do the tighter free rules cover this workspace right now?
create or replace function public.free_rules_apply(p_workspace_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_starts timestamptz;
begin
  if public.is_self_hosted() then return false; end if;
  select r.starts_at into v_starts from public.free_plan_rules r limit 1;
  if v_starts is null then return false; end if;
  if not exists (
    select 1 from public.workspaces w
    join auth.users u on u.id = w.owner_id
    where w.id = p_workspace_id and u.created_at >= v_starts
  ) then
    return false;
  end if;
  return public.workspace_plan(p_workspace_id) = 'free';
end $function$;

-- Posts that used, or will use, a slot in this month: sent ones from the
-- ledger, plus the ones still waiting to go out in it.
create or replace function public.owner_month_posts(p_owner_id uuid, p_month text, p_except uuid default null)
returns integer
language sql
stable
security definer
set search_path to 'public'
as $function$
  select count(*)::integer from (
    select m.post_key as k
      from public.post_month_usage m
      where m.owner_id = p_owner_id and m.month = p_month
    union
    select coalesce(p.chain_id, p.id)
      from public.post_targets t
      join public.posts p on p.id = t.post_id
      join public.workspaces w on w.id = p.workspace_id
      where w.owner_id = p_owner_id
        and not coalesce(w.is_payg, false)
        and t.status in ('queued', 'publishing', 'needs_approval')
        and public.usage_month_of(greatest(coalesce(t.scheduled_at, now()), now())) = p_month
  ) x
  where p_except is null or x.k <> p_except;
$function$;

create or replace function public.enforce_free_month_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ws uuid;
  v_owner uuid;
  v_key uuid;
  v_month text;
  v_limit integer;
begin
  if new.status not in ('queued', 'publishing', 'needs_approval') then return new; end if;
  v_month := public.usage_month_of(greatest(coalesce(new.scheduled_at, now()), now()));

  -- Already waiting: approving, publishing, retrying or moving it inside its
  -- month is free, and so is anything done to a post whose time has come.
  if tg_op = 'UPDATE' and old.status in ('queued', 'publishing', 'needs_approval') then
    if coalesce(old.scheduled_at, now()) <= now()
       or public.usage_month_of(old.scheduled_at) = v_month then
      return new;
    end if;
  end if;

  select p.workspace_id, coalesce(p.chain_id, p.id), w.owner_id
    into v_ws, v_key, v_owner
    from public.posts p
    join public.workspaces w on w.id = p.workspace_id
    where p.id = new.post_id;
  if v_ws is null or not public.free_rules_apply(v_ws) then return new; end if;

  -- Two posts saved at the same moment must not both take the last slot.
  perform pg_advisory_xact_lock(hashtextextended('free_month:' || v_owner::text, 0));

  -- The post already holds a slot in this month (another channel, or an edit
  -- being saved again).
  if exists (
    select 1 from public.post_month_usage m
    where m.owner_id = v_owner and m.month = v_month and m.post_key = v_key
  ) or exists (
    select 1 from public.post_targets t
    join public.posts p on p.id = t.post_id
    where coalesce(p.chain_id, p.id) = v_key
      and p.workspace_id = v_ws
      and t.status in ('queued', 'publishing', 'needs_approval')
      and public.usage_month_of(greatest(coalesce(t.scheduled_at, now()), now())) = v_month
  ) then
    return new;
  end if;

  select r.posts_per_month into v_limit from public.free_plan_rules r limit 1;
  if public.owner_month_posts(v_owner, v_month, v_key) >= v_limit then
    raise exception 'POST_LIMIT: The free plan includes % posts a month and yours are used for %. Save this as a draft, pick a date from %, or upgrade to keep posting.',
      v_limit,
      to_char(to_date(v_month, 'YYYY-MM'), 'FMMonth'),
      to_char(to_date(v_month, 'YYYY-MM') + interval '1 month', 'FMDD FMMonth')
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists post_targets_month_limit on public.post_targets;
create trigger post_targets_month_limit
  before insert or update of status, scheduled_at on public.post_targets
  for each row execute function public.enforce_free_month_limit();

-- Record a post the moment it goes out. Never allowed to stop a publish.
create or replace function public.record_post_month()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  begin
    insert into public.post_month_usage (owner_id, month, post_key)
    select w.owner_id, public.usage_month_of(coalesce(new.sent_at, now())), coalesce(p.chain_id, p.id)
      from public.posts p
      join public.workspaces w on w.id = p.workspace_id
      where p.id = new.post_id and w.owner_id is not null and not coalesce(w.is_payg, false)
    on conflict do nothing;
  exception when others then
    raise warning 'record_post_month: %', sqlerrm;
  end;
  return null;
end $function$;

drop trigger if exists post_targets_month_usage on public.post_targets;
create trigger post_targets_month_usage
  after insert or update of status on public.post_targets
  for each row when (new.status = 'sent') execute function public.record_post_month();

-- What the apps show: "14 of 20 posts used". active = false means the tighter
-- rules do not cover this workspace and nothing should be locked or counted.
create or replace function public.free_plan_status(p_workspace_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_owner uuid;
  v_month text := public.usage_month_of(now());
begin
  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.is_workspace_member(p_workspace_id)
    or public.is_app_admin()
  ) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  if not public.free_rules_apply(p_workspace_id) then
    return jsonb_build_object('active', false);
  end if;
  select w.owner_id into v_owner from public.workspaces w where w.id = p_workspace_id;
  return jsonb_build_object(
    'active', true,
    'limit', (select r.posts_per_month from public.free_plan_rules r limit 1),
    'used', public.owner_month_posts(v_owner, v_month),
    'month', v_month,
    'resetsOn', to_char(to_date(v_month, 'YYYY-MM') + interval '1 month', 'YYYY-MM-DD')
  );
end $function$;

revoke all on function public.free_rules_apply(uuid) from public, anon, authenticated;
revoke all on function public.owner_month_posts(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.enforce_free_month_limit() from public, anon, authenticated;
revoke all on function public.record_post_month() from public, anon, authenticated;
revoke all on function public.free_plan_status(uuid) from public, anon;
grant execute on function public.free_rules_apply(uuid) to service_role;
grant execute on function public.owner_month_posts(uuid, text, uuid) to service_role;
grant execute on function public.free_plan_status(uuid) to authenticated, service_role;

commit;
notify pgrst, 'reload schema';
