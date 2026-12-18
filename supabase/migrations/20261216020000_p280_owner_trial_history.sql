-- P280 - Permanent owner trial history and expired trial normalization.
--
-- Trial eligibility used to depend only on subscriptions.trial_started_at,
-- which lives on a workspace row and can be overwritten when subscriptions are
-- replaced. Record the owner's first trial permanently in its own table and
-- atomically claim it at trial start.

begin;

create table if not exists public.owner_trial_history (
  user_id uuid primary key references auth.users (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  plan text,
  source text not null default 'stripe',
  first_trial_started_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.owner_trial_history enable row level security;
revoke all on public.owner_trial_history from public, anon, authenticated;
grant select, insert, update, delete on public.owner_trial_history to service_role;

-- Backfill every owner who already has a recorded trial start, keeping the
-- earliest one. This also permanently counts current expired-trial rows.
insert into public.owner_trial_history (user_id, workspace_id, plan, source, first_trial_started_at)
select distinct on (w.owner_id)
  w.owner_id,
  s.workspace_id,
  s.plan,
  coalesce(nullif(s.billing_provider, ''), 'stripe'),
  s.trial_started_at
from public.subscriptions s
join public.workspaces w on w.id = s.workspace_id
where s.trial_started_at is not null
order by w.owner_id, s.trial_started_at asc
on conflict (user_id) do nothing;

-- Atomically claim the owner's one trial. True only for the first caller.
create or replace function public.claim_owner_trial(
  p_workspace_id uuid,
  p_plan text default null,
  p_source text default 'stripe'
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_rows integer;
begin
  select owner_id into v_owner from public.workspaces where id = p_workspace_id;
  if v_owner is null then return false; end if;
  insert into public.owner_trial_history (user_id, workspace_id, plan, source, first_trial_started_at)
  values (v_owner, p_workspace_id, p_plan, coalesce(nullif(p_source, ''), 'stripe'), now())
  on conflict (user_id) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;
revoke all on function public.claim_owner_trial(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_owner_trial(uuid, text, text) to service_role;

-- A trialing subscription whose period has ended is no longer in trial. Fix
-- stale rows immediately and keep them normalized on a 5-minute schedule.
create or replace function public.normalize_expired_trials()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.subscriptions
  set status = 'canceled',
      plan = 'free',
      billing_interval = null,
      cancel_at_period_end = false,
      updated_at = now()
  where status = 'trialing'
    and current_period_end is not null
    and current_period_end <= now();
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;
revoke all on function public.normalize_expired_trials() from public, anon, authenticated;
grant execute on function public.normalize_expired_trials() to service_role;

select public.normalize_expired_trials();

do $$
begin
  if exists (select 1 from cron.job where jobname = 'sosial-normalize-expired-trials') then
    perform cron.unschedule('sosial-normalize-expired-trials');
  end if;
  perform cron.schedule(
    'sosial-normalize-expired-trials',
    '*/5 * * * *',
    'select public.normalize_expired_trials()'
  );
end $$;

commit;
notify pgrst, 'reload schema';
