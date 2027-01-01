-- P356 (self-hosted) · What the AI credit meters read.
--
-- The hosted service also charges credits for posts to X and sells extra
-- credits. None of that is part of the open-source release: posts to X cost
-- nothing here, and credits are only the monthly AI allowance of the plans you
-- set up yourself (none with the default, everything-unlocked setup).

create or replace function public.credit_status(p_workspace_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_limit integer;
  v_used integer;
begin
  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.is_workspace_member(p_workspace_id)
    or public.is_app_admin()
  ) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  v_limit := public.workspace_limit(p_workspace_id, 'ai_credits')::integer;
  select ai_credits into v_used from public.usage_counters
   where workspace_id = p_workspace_id and month = v_month;
  v_used := coalesce(v_used, 0);
  return jsonb_build_object(
    'month', v_month,
    'used', v_used,
    'limit', v_limit,
    'bought', 0,
    'remaining', case when v_limit is null then null else greatest(0, v_limit - v_used) end,
    'x_uses_credits', false,
    'x_waits_for_payment', false
  );
end $$;
revoke all on function public.credit_status(uuid) from public, anon;
grant execute on function public.credit_status(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
