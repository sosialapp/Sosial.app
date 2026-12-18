-- P297 · PAYG wallet top-up bonus credit
--
-- Top-ups of $25+ earn bonus credit at tiered rates. The bonus is calculated
-- server-side and stored on the pending top-up row; the wallet is credited
-- with paid credit + bonus only when Stripe confirms payment.

alter table public.api_topups
  add column if not exists bonus_micros bigint not null default 0,
  add column if not exists bonus_bps integer not null default 0;

alter table public.api_topups
  drop constraint if exists api_topups_bonus_micros_check;
alter table public.api_topups
  add constraint api_topups_bonus_micros_check check (
    bonus_micros >= 0
    and bonus_micros <= credit_micros
  );

alter table public.api_topups
  drop constraint if exists api_topups_bonus_bps_check;
alter table public.api_topups
  add constraint api_topups_bonus_bps_check check (bonus_bps >= 0 and bonus_bps <= 5000);

create or replace function public.api_wallet_topup(
  p_topup_id uuid,
  p_stripe_session text default null,
  p_payment_intent text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  t public.api_topups%rowtype;
  v_balance bigint;
  v_bonus bigint;
  v_total bigint;
begin
  select * into t from public.api_topups where id = p_topup_id for update;
  if not found then
    raise exception 'api_topup_not_found';
  end if;
  if t.status = 'paid' then
    select balance_micros into v_balance from public.api_wallets where workspace_id = t.workspace_id;
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'balance_micros', coalesce(v_balance, 0),
      'bonus_micros', coalesce(t.bonus_micros, 0)
    );
  end if;
  if t.status in ('refunded', 'disputed') then
    return jsonb_build_object('ok', false, 'code', 'topup_reversed');
  end if;

  v_bonus := coalesce(t.bonus_micros, 0);
  if v_bonus < 0 or v_bonus > t.credit_micros then
    raise exception 'api_topup_invalid_bonus';
  end if;
  v_total := t.credit_micros + v_bonus;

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
     set balance_micros = balance_micros + v_total,
         updated_at = now()
   where workspace_id = t.workspace_id
   returning balance_micros into v_balance;

  insert into public.api_ledger_entries
    (workspace_id, action, units, unit_price_micros, amount_micros, direction, status,
     request_id, idempotency_key, metadata)
  values
    (t.workspace_id, 'topup', 1, v_total, v_total, 'credit', 'posted',
     'topup:' || t.id::text, 'topup:' || t.id::text,
     jsonb_build_object(
       'topup_id', t.id,
       'credit_micros', t.credit_micros,
       'bonus_micros', v_bonus,
       'bonus_bps', t.bonus_bps,
       'fee_micros', t.fee_micros,
       'charged_micros', t.charged_micros
     ));

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'balance_micros', v_balance,
    'credit_micros', t.credit_micros,
    'bonus_micros', v_bonus
  );
end $function$;
