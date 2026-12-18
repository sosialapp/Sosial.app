-- P286 - On-demand analytics refresh for PAYG developer accounts.
--
-- PAYG keys have no Sosial workspace membership, so request_analytics_refresh
-- cannot be called for them. This service-role helper queues the same
-- followers and full post analytics snapshots for a hidden PAYG workspace,
-- deduped per channel per minute so an API refresh button cannot burn
-- provider limits.
begin;

create or replace function public.request_payg_analytics_refresh(p_workspace uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_min bigint := floor(extract(epoch from now()) / 60);
  v_followers integer := 0;
  v_full integer := 0;
begin
  if p_workspace is null
     or not exists (select 1 from public.payg_accounts where workspace_id = p_workspace) then
    raise exception 'not_a_payg_workspace';
  end if;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'followers_only', true, 'on_demand', true),
         now(),
         'snapshot:payg:followers:' || cc.id::text || ':' || v_min::text
  from public.connected_channels cc
  where cc.workspace_id = p_workspace
    and cc.status = 'connected'
  on conflict (idempotency_key) do nothing;
  get diagnostics v_followers = row_count;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'on_demand', true),
         now(),
         'snapshot:payg:full:' || cc.id::text || ':' || v_min::text
  from public.connected_channels cc
  where cc.workspace_id = p_workspace
    and cc.status = 'connected'
  on conflict (idempotency_key) do nothing;
  get diagnostics v_full = row_count;

  return v_followers + v_full;
end $$;

revoke all on function public.request_payg_analytics_refresh(uuid) from public, anon, authenticated;
grant execute on function public.request_payg_analytics_refresh(uuid) to service_role;

commit;
notify pgrst, 'reload schema';
