-- P288 - PAYG API webhooks, publish-time billing holds, per-key caps and
-- larger agency queue limits.
begin;

-- ------------------------------------------------------- per-key spend caps ---
alter table public.workspace_api_keys
  add column if not exists daily_spend_cap_micros bigint,
  add column if not exists monthly_spend_cap_micros bigint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'workspace_api_keys_daily_cap_check') then
    alter table public.workspace_api_keys
      add constraint workspace_api_keys_daily_cap_check
      check (daily_spend_cap_micros is null or daily_spend_cap_micros >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'workspace_api_keys_monthly_cap_check') then
    alter table public.workspace_api_keys
      add constraint workspace_api_keys_monthly_cap_check
      check (monthly_spend_cap_micros is null or monthly_spend_cap_micros >= 0);
  end if;
end $$;

-- --------------------------------------------------- temp media upload flow ---
alter table public.api_temp_media
  add column if not exists status text not null default 'ready'
    check (status in ('pending', 'ready', 'failed'));

-- ------------------------------------------------------ publish-time holds ---
alter table public.post_targets
  add column if not exists payg_hold_id uuid,
  add column if not exists payg_hold_micros bigint;

create or replace function public.settle_payg_target_hold()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_hold_status text;
begin
  if tg_op = 'DELETE' then
    if old.payg_hold_id is not null then
      select status into v_hold_status from public.api_ledger_entries where id = old.payg_hold_id;
      if v_hold_status = 'held' then
        perform public.api_wallet_release(old.payg_hold_id, 'target_deleted');
      end if;
    end if;
    return old;
  end if;

  if new.payg_hold_id is null then return new; end if;
  if new.status is not distinct from old.status then return new; end if;

  select status into v_hold_status from public.api_ledger_entries where id = new.payg_hold_id;
  if v_hold_status is distinct from 'held' then return new; end if;

  if new.status = 'sent' then
    perform public.api_wallet_capture(new.payg_hold_id, null);
  elsif new.status in ('failed', 'skipped') then
    perform public.api_wallet_release(new.payg_hold_id, 'target_' || new.status);
  end if;
  return new;
end $$;

drop trigger if exists post_targets_payg_hold on public.post_targets;
create trigger post_targets_payg_hold
  after update of status or delete on public.post_targets
  for each row execute function public.settle_payg_target_hold();

-- ------------------------------------------------------ reserve with key caps ---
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
  v_key_day_cap bigint;
  v_key_month_cap bigint;
begin
  if p_workspace_id is null then raise exception 'workspace_required'; end if;
  if p_action is null or btrim(p_action) = '' then raise exception 'action_required'; end if;
  if p_amount_micros is null or p_amount_micros < 0 then raise exception 'invalid_amount'; end if;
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

  if w.daily_spend_cap_micros is not null or w.monthly_spend_cap_micros is not null or p_api_key_id is not null then
    if p_api_key_id is not null then
      select daily_spend_cap_micros, monthly_spend_cap_micros
        into v_key_day_cap, v_key_month_cap
        from public.workspace_api_keys where id = p_api_key_id;
    end if;
    if w.daily_spend_cap_micros is not null or v_key_day_cap is not null then
      select coalesce(sum(amount_micros), 0)::bigint into v_day_spent
        from public.api_ledger_entries
       where workspace_id = p_workspace_id
         and direction = 'hold'
         and status in ('held', 'captured')
         and created_at >= v_day_start;
      if w.daily_spend_cap_micros is not null and v_day_spent + p_amount_micros > w.daily_spend_cap_micros then
        return jsonb_build_object(
          'ok', false, 'code', 'daily_spend_limit', 'scope', 'account',
          'limit_micros', w.daily_spend_cap_micros,
          'spent_micros', v_day_spent,
          'remaining_micros', greatest(0, w.daily_spend_cap_micros - v_day_spent)
        );
      end if;
      if v_key_day_cap is not null then
        select coalesce(sum(amount_micros), 0)::bigint into v_available
          from public.api_ledger_entries
         where workspace_id = p_workspace_id
           and api_key_id = p_api_key_id
           and direction = 'hold'
           and status in ('held', 'captured')
           and created_at >= v_day_start;
        if v_available + p_amount_micros > v_key_day_cap then
          return jsonb_build_object(
            'ok', false, 'code', 'daily_spend_limit', 'scope', 'key',
            'limit_micros', v_key_day_cap,
            'spent_micros', v_available,
            'remaining_micros', greatest(0, v_key_day_cap - v_available)
          );
        end if;
      end if;
    end if;
    if w.monthly_spend_cap_micros is not null or v_key_month_cap is not null then
      select coalesce(sum(amount_micros), 0)::bigint into v_month_spent
        from public.api_ledger_entries
       where workspace_id = p_workspace_id
         and direction = 'hold'
         and status in ('held', 'captured')
         and created_at >= v_month_start;
      if w.monthly_spend_cap_micros is not null and v_month_spent + p_amount_micros > w.monthly_spend_cap_micros then
        return jsonb_build_object(
          'ok', false, 'code', 'monthly_spend_limit', 'scope', 'account',
          'limit_micros', w.monthly_spend_cap_micros,
          'spent_micros', v_month_spent,
          'remaining_micros', greatest(0, w.monthly_spend_cap_micros - v_month_spent)
        );
      end if;
      if v_key_month_cap is not null then
        select coalesce(sum(amount_micros), 0)::bigint into v_available
          from public.api_ledger_entries
         where workspace_id = p_workspace_id
           and api_key_id = p_api_key_id
           and direction = 'hold'
           and status in ('held', 'captured')
           and created_at >= v_month_start;
        if v_available + p_amount_micros > v_key_month_cap then
          return jsonb_build_object(
            'ok', false, 'code', 'monthly_spend_limit', 'scope', 'key',
            'limit_micros', v_key_month_cap,
            'spent_micros', v_available,
            'remaining_micros', greatest(0, v_key_month_cap - v_available)
          );
        end if;
      end if;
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
     set reserved_micros = reserved_micros + p_amount_micros, updated_at = now()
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

-- ----------------------------------------------------- larger queue limits ---
create or replace function public.enforce_publish_queue_safety()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
  v_is_payg boolean;
  v_channel_limit integer := 500;
  v_plan_limit integer;
  v_count integer;
begin
  if new.status not in ('queued', 'needs_approval', 'publishing') then
    return new;
  end if;

  if new.scheduled_at is not null and new.scheduled_at > now() + interval '90 days' then
    if tg_op = 'INSERT' then
      raise exception 'POST_LIMIT: Posts can be scheduled at most 90 days ahead.'
        using errcode = 'P0001';
    elsif new.scheduled_at is distinct from old.scheduled_at then
      raise exception 'POST_LIMIT: Posts can be scheduled at most 90 days ahead.'
        using errcode = 'P0001';
    end if;
  end if;

  select p.workspace_id, w.is_payg
    into v_ws, v_is_payg
  from public.posts p
  join public.workspaces w on w.id = p.workspace_id
  where p.id = new.post_id;
  v_is_payg := coalesce(v_is_payg, false);

  if not v_is_payg then
    select scheduled_posts_per_channel
      into v_plan_limit
    from public.plan_limits
    where plan = public.workspace_plan(v_ws);
    v_channel_limit := greatest(100, coalesce(v_plan_limit, 100));
  end if;

  select count(*)
    into v_count
  from public.post_targets
  where channel_id = new.channel_id
    and id <> new.id
    and status in ('queued', 'needs_approval', 'publishing');
  if v_count >= v_channel_limit then
    raise exception 'POST_LIMIT: This channel already has % queued posts. Wait for some to publish or remove one.',
      v_channel_limit
      using errcode = 'P0001';
  end if;

  if v_is_payg then
    select count(*)
      into v_count
    from public.post_targets pt
    join public.posts p on p.id = pt.post_id
    where p.workspace_id = v_ws
      and pt.id <> new.id
      and pt.status in ('queued', 'needs_approval', 'publishing');
    if v_count >= 5000 then
      raise exception 'POST_LIMIT: This PAYG account already has 5000 queued posts. Wait for some to publish or remove one.'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end $$;

-- ----------------------------------------------------------- webhooks tables ---
create table if not exists public.payg_webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  url text not null,
  secret text not null,
  events text[] not null default array['*'],
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payg_webhook_endpoints_ws_idx
  on public.payg_webhook_endpoints (workspace_id, created_at desc);

create table if not exists public.payg_webhook_deliveries (
  id bigserial primary key,
  endpoint_id uuid not null references public.payg_webhook_endpoints(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event text not null,
  event_id uuid not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null check (status in ('delivered', 'failed')),
  response_status integer,
  error text,
  duration_ms integer,
  created_at timestamptz not null default now()
);
create index if not exists payg_webhook_deliveries_endpoint_idx
  on public.payg_webhook_deliveries (endpoint_id, created_at desc);

alter table public.payg_webhook_endpoints enable row level security;
alter table public.payg_webhook_deliveries enable row level security;
revoke all on public.payg_webhook_endpoints, public.payg_webhook_deliveries from public, anon, authenticated;
grant select, insert, update, delete on public.payg_webhook_endpoints, public.payg_webhook_deliveries to service_role;
grant usage, select on sequence public.payg_webhook_deliveries_id_seq to service_role;

drop trigger if exists trg_payg_webhook_endpoints_touch on public.payg_webhook_endpoints;
create trigger trg_payg_webhook_endpoints_touch
  before update on public.payg_webhook_endpoints
  for each row execute function public.touch_updated_at();

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target','refresh_token','snapshot_analytics','cleanup_media','send_invite','sync_avatars','send_push','delete_post_target','sync_inbox','sync_comments','send_message','reply_comment','meta_subscribe','moderate_comment','auto_reply','push_user','learn_bank','sync_channel_posts','delete_channel_post','send_private_reply','start_conversation','sync_mentions','zap_daily','cleanup_payg_post','deliver_webhook'
]));

create or replace function public.enqueue_payg_webhook_event(
  p_workspace_id uuid,
  p_event text,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_id uuid := gen_random_uuid();
begin
  if p_workspace_id is null or not exists (
    select 1 from public.workspaces where id = p_workspace_id and is_payg = true
  ) then
    return;
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'deliver_webhook',
         jsonb_build_object(
           'endpoint_id', e.id,
           'workspace_id', p_workspace_id,
           'event', p_event,
           'event_id', v_event_id,
           'payload', p_payload
         ),
         now(),
         'webhook:' || v_event_id::text || ':' || e.id::text
  from public.payg_webhook_endpoints e
  where e.workspace_id = p_workspace_id
    and e.active = true
    and (e.events @> array[p_event] or e.events @> array['*'])
  on conflict (idempotency_key) do nothing;
end $$;

revoke all on function public.enqueue_payg_webhook_event(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_payg_webhook_event(uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------- event triggers ---
create or replace function public.payg_webhook_post_target()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_event text;
  v_platform text;
  v_payload jsonb;
begin
  if new.status is not distinct from old.status then return new; end if;
  if new.status not in ('sent', 'failed', 'skipped') then return new; end if;
  select p.workspace_id into v_ws from public.posts p where p.id = new.post_id;
  if v_ws is null then return new; end if;

  if new.status = 'sent' then v_event := 'post.published';
  elsif new.status = 'failed' then v_event := 'post.failed';
  else v_event := 'post.failed'; end if;

  v_platform := case when new.provider::text = 'x' then 'twitter' else new.provider::text end;
  v_payload := jsonb_build_object(
    'postId', new.post_id,
    'targetId', new.id,
    'accountId', new.channel_id,
    'platform', v_platform,
    'status', case when new.status = 'sent' then 'published' else 'failed' end,
    'platformPostId', new.remote_id,
    'platformPostUrl', new.remote_url,
    'errorMessage', new.last_error,
    'completedAt', now()
  );
  perform public.enqueue_payg_webhook_event(v_ws, v_event, v_payload);
  return new;
end $$;

drop trigger if exists post_targets_payg_webhook on public.post_targets;
create trigger post_targets_payg_webhook
  after update of status on public.post_targets
  for each row execute function public.payg_webhook_post_target();

create or replace function public.payg_webhook_comment()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_own then return new; end if;
  perform public.enqueue_payg_webhook_event(
    new.workspace_id,
    'comment.created',
    jsonb_build_object(
      'commentId', new.id,
      'accountId', new.channel_id,
      'platform', new.platform,
      'postId', new.external_post_id,
      'parentId', new.parent_external_id,
      'authorName', new.author_name,
      'content', new.body,
      'createdAt', new.created_at
    )
  );
  return new;
end $$;

drop trigger if exists comments_payg_webhook on public.comments;
create trigger comments_payg_webhook
  after insert on public.comments
  for each row execute function public.payg_webhook_comment();

create or replace function public.payg_webhook_message()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations%rowtype;
begin
  if new.direction <> 'in' then return new; end if;
  select * into v_conv from public.conversations where id = new.conversation_id;
  if not found then return new; end if;
  perform public.enqueue_payg_webhook_event(
    v_conv.workspace_id,
    'message.received',
    jsonb_build_object(
      'messageId', new.id,
      'conversationId', v_conv.id,
      'accountId', v_conv.channel_id,
      'platform', v_conv.platform,
      'participantName', v_conv.participant_name,
      'content', new.body,
      'sentAt', new.sent_at
    )
  );
  return new;
end $$;

drop trigger if exists messages_payg_webhook on public.messages;
create trigger messages_payg_webhook
  after insert on public.messages
  for each row execute function public.payg_webhook_message();

create or replace function public.payg_webhook_channel()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_platform text;
begin
  if not exists (select 1 from public.workspaces where id = new.workspace_id and is_payg = true) then
    return new;
  end if;
  v_platform := case when new.provider::text = 'x' then 'twitter' else new.provider::text end;
  if tg_op = 'INSERT' and new.status = 'connected' then
    perform public.enqueue_payg_webhook_event(
      new.workspace_id, 'account.connected',
      jsonb_build_object('accountId', new.id, 'platform', v_platform, 'username', coalesce(new.handle, new.display_name, new.external_id), 'connectedAt', new.connected_at)
    );
  elsif tg_op = 'UPDATE' and old.status = 'connected' and new.status <> 'connected' then
    perform public.enqueue_payg_webhook_event(
      new.workspace_id, 'account.disconnected',
      jsonb_build_object('accountId', new.id, 'platform', v_platform, 'username', coalesce(new.handle, new.display_name, new.external_id), 'status', new.status)
    );
  end if;
  return new;
end $$;

drop trigger if exists connected_channels_payg_webhook on public.connected_channels;
create trigger connected_channels_payg_webhook
  after insert or update of status on public.connected_channels
  for each row execute function public.payg_webhook_channel();

create or replace function public.payg_webhook_wallet()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.auto_topup_last_error is distinct from new.auto_topup_last_error and new.auto_topup_last_error is not null then
    perform public.enqueue_payg_webhook_event(
      new.workspace_id, 'wallet.auto_topup_failed',
      jsonb_build_object('error', new.auto_topup_last_error, 'attemptedAt', coalesce(new.auto_topup_last_attempt_at, now()))
    );
  end if;
  if (old.balance_micros - old.reserved_micros) > 5000000
     and (new.balance_micros - new.reserved_micros) <= 5000000 then
    perform public.enqueue_payg_webhook_event(
      new.workspace_id, 'wallet.low_balance',
      jsonb_build_object('availableMicros', greatest(0, new.balance_micros - new.reserved_micros), 'thresholdMicros', 5000000)
    );
  end if;
  if new.status is distinct from old.status and new.status <> 'active' then
    perform public.enqueue_payg_webhook_event(
      new.workspace_id, 'wallet.frozen',
      jsonb_build_object('status', new.status)
    );
  end if;
  return new;
end $$;

drop trigger if exists api_wallets_payg_webhook on public.api_wallets;
create trigger api_wallets_payg_webhook
  after update on public.api_wallets
  for each row execute function public.payg_webhook_wallet();

commit;

notify pgrst, 'reload schema';
