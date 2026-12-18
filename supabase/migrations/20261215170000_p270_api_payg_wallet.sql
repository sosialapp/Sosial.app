-- P270 — Paid API pay-as-you-go wallet foundation.
--
-- The API PAYG product has its own prepaid USD wallet, separate from Sosial's
-- normal subscription plans. Existing workspace API keys continue under their
-- plan billing_mode ('plan'); only keys created for the new product use
-- billing_mode='payg' and are metered against this wallet.
--
-- Money is stored in micro-dollars (1 USD = 1,000,000 micros).
-- A paid action is two-phase:
--   reserve -> hold (balance stays, reserved rises)
--   capture -> held amount becomes spend
--   release -> held amount is returned on failure
--
-- Tables have RLS with no client policies: only server routes / service_role
-- touch them. No post content, comments, DMs, media or tokens are stored here.
--
-- Pricing for top-ups is decided in the web app; this migration only records
-- credits, fee, charged total, and the wallet ledger.

begin;

-- --------------------------------------------------------- API key mode ---
alter table public.workspace_api_keys
  add column if not exists billing_mode text not null default 'plan';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'workspace_api_keys_billing_mode_check'
  ) then
    alter table public.workspace_api_keys
      add constraint workspace_api_keys_billing_mode_check
      check (billing_mode in ('plan', 'payg'));
  end if;
end $$;

-- ---------------------------------------------------------------- tables ---
create table if not exists public.api_wallets (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  balance_micros bigint not null default 0 check (balance_micros >= 0),
  reserved_micros bigint not null default 0 check (reserved_micros >= 0),
  auto_topup_enabled boolean not null default false,
  auto_topup_threshold_micros bigint not null default 5000000 check (auto_topup_threshold_micros >= 0),
  auto_topup_amount_micros bigint not null default 25000000 check (auto_topup_amount_micros > 0),
  monthly_spend_cap_micros bigint check (monthly_spend_cap_micros is null or monthly_spend_cap_micros >= 0),
  status text not null default 'active' check (status in ('active', 'paused', 'frozen')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint api_wallets_reserved_le_balance check (reserved_micros <= balance_micros)
);
alter table public.api_wallets enable row level security;

create table if not exists public.api_topups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  credit_micros bigint not null check (credit_micros > 0),
  fee_micros bigint not null default 0 check (fee_micros >= 0),
  charged_micros bigint not null check (charged_micros > 0),
  currency text not null default 'usd',
  provider text not null default 'stripe',
  stripe_session_id text unique,
  stripe_payment_intent_id text unique,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'expired', 'refunded', 'disputed')),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists api_topups_workspace_idx
  on public.api_topups (workspace_id, created_at desc);
alter table public.api_topups enable row level security;

create table if not exists public.api_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  profile_id uuid,
  api_key_id uuid references public.workspace_api_keys (id) on delete set null,
  action text not null,
  units integer not null default 1 check (units > 0),
  unit_price_micros bigint not null default 0 check (unit_price_micros >= 0),
  amount_micros bigint not null check (amount_micros >= 0),
  direction text not null check (direction in ('credit', 'hold', 'refund', 'adjustment')),
  status text not null check (status in ('posted', 'held', 'captured', 'released', 'failed')),
  request_id text,
  idempotency_key text,
  provider_request_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists api_ledger_workspace_idx
  on public.api_ledger_entries (workspace_id, created_at desc);
create unique index if not exists api_ledger_workspace_idempotency_idx
  on public.api_ledger_entries (workspace_id, idempotency_key)
  where idempotency_key is not null;
create unique index if not exists api_ledger_workspace_request_idx
  on public.api_ledger_entries (workspace_id, request_id)
  where request_id is not null;
alter table public.api_ledger_entries enable row level security;

drop trigger if exists trg_api_wallets_touch on public.api_wallets;
create trigger trg_api_wallets_touch
  before update on public.api_wallets
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_api_topups_touch on public.api_topups;
create trigger trg_api_topups_touch
  before update on public.api_topups
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_api_ledger_touch on public.api_ledger_entries;
create trigger trg_api_ledger_touch
  before update on public.api_ledger_entries
  for each row execute function public.touch_updated_at();

revoke all on public.api_wallets, public.api_topups, public.api_ledger_entries from public, anon, authenticated;
grant select, insert, update, delete on public.api_wallets, public.api_topups, public.api_ledger_entries to service_role;

-- ------------------------------------------------------------- functions ---
create or replace function public.api_wallet_status(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  w public.api_wallets%rowtype;
  v_balance bigint := 0;
  v_reserved bigint := 0;
begin
  select * into w from public.api_wallets where workspace_id = p_workspace_id;
  if found then
    v_balance := w.balance_micros;
    v_reserved := w.reserved_micros;
    return jsonb_build_object(
      'balance_micros', v_balance,
      'reserved_micros', v_reserved,
      'available_micros', greatest(0, v_balance - v_reserved),
      'status', w.status,
      'auto_topup_enabled', w.auto_topup_enabled,
      'auto_topup_threshold_micros', w.auto_topup_threshold_micros,
      'auto_topup_amount_micros', w.auto_topup_amount_micros,
      'monthly_spend_cap_micros', w.monthly_spend_cap_micros
    );
  end if;
  return jsonb_build_object(
    'balance_micros', 0,
    'reserved_micros', 0,
    'available_micros', 0,
    'status', 'active',
    'auto_topup_enabled', false,
    'auto_topup_threshold_micros', 5000000,
    'auto_topup_amount_micros', 25000000,
    'monthly_spend_cap_micros', null
  );
end $$;

create or replace function public.api_wallet_topup(
  p_topup_id uuid,
  p_stripe_session text default null,
  p_payment_intent text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.api_topups%rowtype;
  v_balance bigint;
begin
  select * into t from public.api_topups where id = p_topup_id for update;
  if not found then
    raise exception 'api_topup_not_found';
  end if;
  if t.status = 'paid' then
    select balance_micros into v_balance from public.api_wallets where workspace_id = t.workspace_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'balance_micros', coalesce(v_balance, 0));
  end if;
  if t.status in ('refunded', 'disputed') then
    return jsonb_build_object('ok', false, 'code', 'topup_reversed');
  end if;

  update public.api_topups
     set status = 'paid',
         paid_at = coalesce(paid_at, now()),
         stripe_session_id = coalesce(stripe_session_id, p_stripe_session),
         stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent),
         updated_at = now()
   where id = t.id;

  insert into public.api_wallets (workspace_id)
  values (t.workspace_id)
  on conflict (workspace_id) do nothing;

  update public.api_wallets
     set balance_micros = balance_micros + t.credit_micros,
         updated_at = now()
   where workspace_id = t.workspace_id
   returning balance_micros into v_balance;

  insert into public.api_ledger_entries
    (workspace_id, action, units, unit_price_micros, amount_micros, direction, status,
     request_id, idempotency_key, metadata)
  values
    (t.workspace_id, 'topup', 1, t.credit_micros, t.credit_micros, 'credit', 'posted',
     'topup:' || t.id::text, 'topup:' || t.id::text,
     jsonb_build_object('topup_id', t.id, 'fee_micros', t.fee_micros, 'charged_micros', t.charged_micros));

  return jsonb_build_object('ok', true, 'duplicate', false, 'balance_micros', v_balance);
end $$;

create or replace function public.api_wallet_reserve(
  p_workspace_id uuid,
  p_api_key_id uuid,
  p_action text,
  p_amount_micros bigint,
  p_request_id text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  w public.api_wallets%rowtype;
  v_available bigint;
  v_existing public.api_ledger_entries%rowtype;
  v_hold_id uuid;
begin
  if p_workspace_id is null then
    raise exception 'workspace_required';
  end if;
  if p_action is null or btrim(p_action) = '' then
    raise exception 'action_required';
  end if;
  if p_amount_micros is null or p_amount_micros < 0 then
    raise exception 'invalid_amount';
  end if;
  if p_api_key_id is not null and not exists (
    select 1 from public.workspace_api_keys
    where id = p_api_key_id and workspace_id = p_workspace_id
  ) then
    raise exception 'api_key_workspace_mismatch';
  end if;

  select * into w from public.api_wallets where workspace_id = p_workspace_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'insufficient_balance', 'available_micros', 0,
      'required_micros', p_amount_micros);
  end if;

  if p_idempotency_key is not null then
    select * into v_existing
      from public.api_ledger_entries
     where workspace_id = p_workspace_id
       and idempotency_key = p_idempotency_key
     limit 1;
    if found then
      return jsonb_build_object(
        'ok', v_existing.status in ('held', 'captured'),
        'duplicate', true,
        'hold_id', v_existing.id,
        'status', v_existing.status,
        'amount_micros', v_existing.amount_micros,
        'code', case when v_existing.status in ('held', 'captured') then null else 'idempotent_' || v_existing.status end
      );
    end if;
  end if;

  if w.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'wallet_' || w.status);
  end if;

  v_available := w.balance_micros - w.reserved_micros;
  if v_available < p_amount_micros then
    return jsonb_build_object(
      'ok', false, 'code', 'insufficient_balance',
      'available_micros', v_available, 'required_micros', p_amount_micros
    );
  end if;

  insert into public.api_ledger_entries
    (workspace_id, api_key_id, action, units, unit_price_micros, amount_micros,
     direction, status, request_id, idempotency_key)
  values
    (p_workspace_id, p_api_key_id, p_action, 1, p_amount_micros, p_amount_micros,
     'hold', 'held', p_request_id, p_idempotency_key)
  returning id into v_hold_id;

  update public.api_wallets
     set reserved_micros = reserved_micros + p_amount_micros,
         updated_at = now()
   where workspace_id = p_workspace_id;

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'hold_id', v_hold_id,
    'status', 'held', 'amount_micros', p_amount_micros
  );
exception
  when unique_violation then
    if p_idempotency_key is not null then
      select * into v_existing
        from public.api_ledger_entries
       where workspace_id = p_workspace_id
         and idempotency_key = p_idempotency_key
       limit 1;
      if found then
        return jsonb_build_object(
          'ok', v_existing.status in ('held', 'captured'),
          'duplicate', true,
          'hold_id', v_existing.id,
          'status', v_existing.status,
          'amount_micros', v_existing.amount_micros,
          'code', case when v_existing.status in ('held', 'captured') then null else 'idempotent_' || v_existing.status end
        );
      end if;
    end if;
    raise;
end $$;

create or replace function public.api_wallet_capture(
  p_hold_id uuid,
  p_provider_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.api_ledger_entries%rowtype;
  w public.api_wallets%rowtype;
  v_balance bigint;
begin
  select * into e from public.api_ledger_entries where id = p_hold_id for update;
  if not found then
    raise exception 'api_hold_not_found';
  end if;
  if e.direction <> 'hold' then
    raise exception 'not_a_hold';
  end if;
  if e.status = 'captured' then
    select balance_micros into v_balance from public.api_wallets where workspace_id = e.workspace_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'balance_micros', coalesce(v_balance, 0));
  end if;
  if e.status <> 'held' then
    return jsonb_build_object('ok', false, 'code', 'hold_' || e.status);
  end if;

  select * into w from public.api_wallets where workspace_id = e.workspace_id for update;
  if not found or w.balance_micros < e.amount_micros or w.reserved_micros < e.amount_micros then
    raise exception 'api_wallet_inconsistent';
  end if;

  update public.api_wallets
     set balance_micros = balance_micros - e.amount_micros,
         reserved_micros = reserved_micros - e.amount_micros,
         updated_at = now()
   where workspace_id = e.workspace_id
   returning balance_micros into v_balance;

  update public.api_ledger_entries
     set status = 'captured',
         provider_request_id = coalesce(provider_request_id, p_provider_request_id),
         updated_at = now()
   where id = e.id;

  return jsonb_build_object('ok', true, 'duplicate', false, 'balance_micros', v_balance);
end $$;

create or replace function public.api_wallet_release(
  p_hold_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e public.api_ledger_entries%rowtype;
begin
  select * into e from public.api_ledger_entries where id = p_hold_id for update;
  if not found then
    raise exception 'api_hold_not_found';
  end if;
  if e.direction <> 'hold' then
    raise exception 'not_a_hold';
  end if;
  if e.status = 'released' then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  if e.status <> 'held' then
    return jsonb_build_object('ok', false, 'code', 'hold_' || e.status);
  end if;

  update public.api_wallets
     set reserved_micros = greatest(0, reserved_micros - e.amount_micros),
         updated_at = now()
   where workspace_id = e.workspace_id;

  update public.api_ledger_entries
     set status = 'released',
         metadata = metadata || jsonb_build_object('reason', left(coalesce(p_reason, ''), 300)),
         updated_at = now()
   where id = e.id;

  return jsonb_build_object('ok', true, 'duplicate', false);
end $$;

create or replace function public.api_wallet_reverse_topup(
  p_payment_intent text,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
begin
  if p_payment_intent is null or btrim(p_payment_intent) = '' then
    return jsonb_build_object('ok', false, 'code', 'missing_payment_intent');
  end if;
  if p_status not in ('refunded', 'disputed') then
    raise exception 'invalid_reversal_status';
  end if;

  select workspace_id into v_ws
    from public.api_topups
   where stripe_payment_intent_id = p_payment_intent
   limit 1;
  if v_ws is null then
    return jsonb_build_object('ok', false, 'code', 'topup_not_found');
  end if;

  update public.api_topups
     set status = p_status, updated_at = now()
   where stripe_payment_intent_id = p_payment_intent
     and status not in ('refunded', 'disputed');

  update public.api_wallets
     set status = 'frozen', updated_at = now()
   where workspace_id = v_ws;

  return jsonb_build_object('ok', true, 'workspace_id', v_ws, 'status', p_status);
end $$;

revoke all on function public.api_wallet_status(uuid) from public, anon, authenticated;
revoke all on function public.api_wallet_topup(uuid, text, text) from public, anon, authenticated;
revoke all on function public.api_wallet_reserve(uuid, uuid, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.api_wallet_capture(uuid, text) from public, anon, authenticated;
revoke all on function public.api_wallet_release(uuid, text) from public, anon, authenticated;
revoke all on function public.api_wallet_reverse_topup(text, text) from public, anon, authenticated;

grant execute on function public.api_wallet_status(uuid) to service_role;
grant execute on function public.api_wallet_topup(uuid, text, text) to service_role;
grant execute on function public.api_wallet_reserve(uuid, uuid, text, bigint, text, text) to service_role;
grant execute on function public.api_wallet_capture(uuid, text) to service_role;
grant execute on function public.api_wallet_release(uuid, text) to service_role;
grant execute on function public.api_wallet_reverse_topup(text, text) to service_role;

commit;

notify pgrst, 'reload schema';
