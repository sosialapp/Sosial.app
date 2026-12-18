-- P287 - PAYG auto top-up settings and daily/monthly spend caps.
--
-- Adds:
-- - daily_spend_cap_micros on api_wallets
-- - auto top-up card, last attempt and last error fields
-- - api_topups.source ('manual' | 'auto')
-- - spend cap enforcement in api_wallet_reserve
-- - api_wallet_claim_auto_topup atomic claim for low-balance triggers
-- - richer api_wallet_status for the PAYG dashboard

begin;

alter table public.api_wallets
  add column if not exists daily_spend_cap_micros bigint,
  add column if not exists auto_topup_last_attempt_at timestamptz,
  add column if not exists auto_topup_last_error text,
  add column if not exists auto_topup_payment_method_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'api_wallets_daily_spend_cap_check'
  ) then
    alter table public.api_wallets
      add constraint api_wallets_daily_spend_cap_check
      check (daily_spend_cap_micros is null or daily_spend_cap_micros >= 0);
  end if;
end $$;

alter table public.api_topups
  add column if not exists source text not null default 'manual';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'api_topups_source_check'
  ) then
    alter table public.api_topups
      add constraint api_topups_source_check
      check (source in ('manual', 'auto'));
  end if;
end $$;

-- ---------------------------------------------------------------- status ---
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
  v_day_start timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_day_spent bigint := 0;
  v_month_spent bigint := 0;
begin
  select coalesce(sum(amount_micros), 0)::bigint into v_day_spent
    from public.api_ledger_entries
   where workspace_id = p_workspace_id
     and direction = 'hold'
     and status = 'captured'
     and created_at >= v_day_start;

  select coalesce(sum(amount_micros), 0)::bigint into v_month_spent
    from public.api_ledger_entries
   where workspace_id = p_workspace_id
     and direction = 'hold'
     and status = 'captured'
     and created_at >= v_month_start;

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
      'auto_topup_card_saved', w.auto_topup_payment_method_id is not null,
      'auto_topup_last_attempt_at', w.auto_topup_last_attempt_at,
      'auto_topup_last_error', w.auto_topup_last_error,
      'daily_spend_cap_micros', w.daily_spend_cap_micros,
      'daily_spend_micros', v_day_spent,
      'monthly_spend_cap_micros', w.monthly_spend_cap_micros,
      'monthly_spend_micros', v_month_spent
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
    'auto_topup_card_saved', false,
    'auto_topup_last_attempt_at', null,
    'auto_topup_last_error', null,
    'daily_spend_cap_micros', null,
    'daily_spend_micros', v_day_spent,
    'monthly_spend_cap_micros', null,
    'monthly_spend_micros', v_month_spent
  );
end $$;

-- --------------------------------------------------------------- reserve ---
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
  v_day_start timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_day_spent bigint := 0;
  v_month_spent bigint := 0;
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

  if w.daily_spend_cap_micros is not null then
    select coalesce(sum(amount_micros), 0)::bigint into v_day_spent
      from public.api_ledger_entries
     where workspace_id = p_workspace_id
       and direction = 'hold'
       and status in ('held', 'captured')
       and created_at >= v_day_start;
    if v_day_spent + p_amount_micros > w.daily_spend_cap_micros then
      return jsonb_build_object(
        'ok', false, 'code', 'daily_spend_limit',
        'limit_micros', w.daily_spend_cap_micros,
        'spent_micros', v_day_spent,
        'remaining_micros', greatest(0, w.daily_spend_cap_micros - v_day_spent)
      );
    end if;
  end if;

  if w.monthly_spend_cap_micros is not null then
    select coalesce(sum(amount_micros), 0)::bigint into v_month_spent
      from public.api_ledger_entries
     where workspace_id = p_workspace_id
       and direction = 'hold'
       and status in ('held', 'captured')
       and created_at >= v_month_start;
    if v_month_spent + p_amount_micros > w.monthly_spend_cap_micros then
      return jsonb_build_object(
        'ok', false, 'code', 'monthly_spend_limit',
        'limit_micros', w.monthly_spend_cap_micros,
        'spent_micros', v_month_spent,
        'remaining_micros', greatest(0, w.monthly_spend_cap_micros - v_month_spent)
      );
    end if;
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

-- ------------------------------------------------------- auto topup claim ---
create or replace function public.api_wallet_claim_auto_topup(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  w public.api_wallets%rowtype;
  v_available bigint;
  v_day_start timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  v_month_start timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_day_spent bigint := 0;
  v_month_spent bigint := 0;
begin
  if p_workspace_id is null then
    raise exception 'workspace_required';
  end if;
  select * into w from public.api_wallets where workspace_id = p_workspace_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_wallet');
  end if;
  if not w.auto_topup_enabled then
    return jsonb_build_object('ok', false, 'code', 'disabled');
  end if;
  if w.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'wallet_' || w.status);
  end if;
  if w.auto_topup_last_attempt_at is not null
     and w.auto_topup_last_attempt_at > now() - interval '5 minutes' then
    return jsonb_build_object('ok', false, 'code', 'cooldown');
  end if;
  if exists (
    select 1 from public.api_topups
     where workspace_id = p_workspace_id
       and source = 'auto'
       and status = 'pending'
       and created_at > now() - interval '15 minutes'
  ) then
    return jsonb_build_object('ok', false, 'code', 'pending');
  end if;

  v_available := w.balance_micros - w.reserved_micros;
  if v_available > w.auto_topup_threshold_micros then
    return jsonb_build_object('ok', false, 'code', 'above_threshold', 'available_micros', v_available);
  end if;

  if w.daily_spend_cap_micros is not null then
    select coalesce(sum(amount_micros), 0)::bigint into v_day_spent
      from public.api_ledger_entries
     where workspace_id = p_workspace_id
       and direction = 'hold'
       and status in ('held', 'captured')
       and created_at >= v_day_start;
    if v_day_spent >= w.daily_spend_cap_micros then
      return jsonb_build_object('ok', false, 'code', 'daily_spend_limit');
    end if;
  end if;

  if w.monthly_spend_cap_micros is not null then
    select coalesce(sum(amount_micros), 0)::bigint into v_month_spent
      from public.api_ledger_entries
     where workspace_id = p_workspace_id
       and direction = 'hold'
       and status in ('held', 'captured')
       and created_at >= v_month_start;
    if v_month_spent >= w.monthly_spend_cap_micros then
      return jsonb_build_object('ok', false, 'code', 'monthly_spend_limit');
    end if;
  end if;

  update public.api_wallets
     set auto_topup_last_attempt_at = now(),
         updated_at = now()
   where workspace_id = p_workspace_id;

  return jsonb_build_object(
    'ok', true,
    'available_micros', v_available,
    'threshold_micros', w.auto_topup_threshold_micros,
    'amount_micros', w.auto_topup_amount_micros,
    'payment_method_id', w.auto_topup_payment_method_id
  );
end $$;

revoke all on function public.api_wallet_status(uuid) from public, anon, authenticated;
revoke all on function public.api_wallet_reserve(uuid, uuid, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.api_wallet_claim_auto_topup(uuid) from public, anon, authenticated;
grant execute on function public.api_wallet_status(uuid) to service_role;
grant execute on function public.api_wallet_reserve(uuid, uuid, text, bigint, text, text) to service_role;
grant execute on function public.api_wallet_claim_auto_topup(uuid) to service_role;

commit;

notify pgrst, 'reload schema';
