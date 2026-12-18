-- P296 · Custom limits act as a floor, not a cap
--
-- The safer behavior for affiliate/partner accounts: a custom override can
-- raise a limit, but never lower the account below its current plan. If the
-- plan is unlimited, or the override is -1 (unlimited), the result is
-- unlimited. Paying for a better plan therefore never makes limits worse.

create or replace function public.resolve_limit(p_base bigint, p_override bigint)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case
    when p_override is null then p_base
    when p_base is null then null
    when p_override = -1 then null
    else greatest(p_base, p_override)
  end;
$$;

create or replace function public.owner_limit(p_owner_id uuid, p_key text)
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_base bigint;
  v_override bigint;
begin
  if public.is_self_hosted() then return null; end if;
  v_base := public.plan_limit_for(public.owner_plan(p_owner_id), p_key);
  v_override := public.limit_override_value(p_owner_id, p_key);
  return public.resolve_limit(v_base, v_override);
end $$;

create or replace function public.workspace_limit(p_workspace_id uuid, p_key text)
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_base bigint;
  v_override bigint;
begin
  if public.is_self_hosted() then return null; end if;
  select w.owner_id into v_owner from public.workspaces w where w.id = p_workspace_id;
  v_base := public.plan_limit_for(public.workspace_plan(p_workspace_id), p_key);
  v_override := public.limit_override_value(v_owner, p_key);
  return public.resolve_limit(v_base, v_override);
end $$;

create or replace function public.channel_total_limit(p_workspace_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_owner uuid;
  v_plan text;
  v_base bigint;
  v_override bigint;
begin
  if public.is_self_hosted() then return null; end if;
  v_plan := public.workspace_plan(p_workspace_id);
  if v_plan = 'free' and public.channel_switch_enabled(p_workspace_id) then
    v_base := 5;
  else
    v_base := public.plan_limit_for(v_plan, 'channels');
  end if;
  select w.owner_id into v_owner from public.workspaces w where w.id = p_workspace_id;
  v_override := public.limit_override_value(v_owner, 'channels');
  return public.resolve_limit(v_base, v_override)::integer;
end $function$;

revoke all on function public.resolve_limit(bigint, bigint) from public, anon, authenticated;
grant execute on function public.resolve_limit(bigint, bigint) to service_role;
revoke all on function public.owner_limit(uuid, text) from public, anon, authenticated;
revoke all on function public.workspace_limit(uuid, text) from public, anon, authenticated;
revoke all on function public.channel_total_limit(uuid) from public, anon, authenticated;
grant execute on function public.owner_limit(uuid, text) to service_role;
grant execute on function public.workspace_limit(uuid, text) to service_role;
grant execute on function public.channel_total_limit(uuid) to service_role;
