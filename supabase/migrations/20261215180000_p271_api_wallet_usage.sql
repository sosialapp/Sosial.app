-- P271 - PAYG API usage summary for the dashboard.
--
-- Aggregates the existing append-only ledger for the Ultimate-only API wallet.
-- One hold row is one API request; captured holds are billable calls and the
-- only rows that contribute to cost. No content or request bodies are stored
-- or returned here.

begin;

create or replace function public.api_wallet_usage(
  p_workspace_id uuid,
  p_since timestamptz,
  p_api_key_id uuid default null,
  p_action text default null
)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with rows as (
    select e.action, e.api_key_id, e.amount_micros, e.status, e.created_at
    from public.api_ledger_entries e
    where e.workspace_id = p_workspace_id
      and e.direction = 'hold'
      and e.created_at >= p_since
      and (p_api_key_id is null or e.api_key_id = p_api_key_id)
      and (p_action is null or e.action = p_action)
  ),
  totals as (
    select
      count(*)::int as requests,
      count(*) filter (where status = 'captured')::int as billable,
      coalesce(sum(amount_micros) filter (where status = 'captured'), 0)::bigint as cost_micros
    from rows
  ),
  daily as (
    select
      to_char(date_trunc('day', created_at at time zone 'UTC'), 'YYYY-MM-DD') as day,
      count(*)::int as requests,
      count(*) filter (where status = 'captured')::int as billable,
      coalesce(sum(amount_micros) filter (where status = 'captured'), 0)::bigint as cost_micros
    from rows
    group by 1
    order by 1
  ),
  by_action as (
    select
      action,
      count(*)::int as requests,
      count(*) filter (where status = 'captured')::int as billable,
      coalesce(sum(amount_micros) filter (where status = 'captured'), 0)::bigint as cost_micros
    from rows
    group by action
    order by cost_micros desc, requests desc
  ),
  by_key as (
    select
      coalesce(api_key_id::text, '') as api_key_id,
      count(*)::int as requests,
      count(*) filter (where status = 'captured')::int as billable,
      coalesce(sum(amount_micros) filter (where status = 'captured'), 0)::bigint as cost_micros
    from rows
    group by api_key_id
    order by cost_micros desc, requests desc
  )
  select jsonb_build_object(
    'requests', (select requests from totals),
    'billable', (select billable from totals),
    'cost_micros', (select cost_micros from totals),
    'daily', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'day', day,
          'requests', requests,
          'billable', billable,
          'cost_micros', cost_micros
        ) order by day
      )
      from daily
    ), '[]'::jsonb),
    'by_action', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'action', action,
          'requests', requests,
          'billable', billable,
          'cost_micros', cost_micros
        ) order by cost_micros desc, requests desc
      )
      from by_action
    ), '[]'::jsonb),
    'by_key', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'api_key_id', api_key_id,
          'requests', requests,
          'billable', billable,
          'cost_micros', cost_micros
        ) order by cost_micros desc, requests desc
      )
      from by_key
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.api_wallet_usage(uuid, timestamptz, uuid, text)
  from public, anon, authenticated;
grant execute on function public.api_wallet_usage(uuid, timestamptz, uuid, text)
  to service_role;

commit;

notify pgrst, 'reload schema';
