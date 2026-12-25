-- P331 - TikTok Shop orders and commission.
-- The worker reads each connected Shop login's affiliate orders about once an
-- hour and keeps one row per product line. Rows hang off the login (p330), so
-- disconnecting, or connecting another account, removes them. No buyer data is
-- stored: TikTok sends none here. Service role only; the website reads totals.
begin;

alter table public.tiktok_shop_logins
  add column if not exists orders_tried_at timestamptz,
  add column if not exists orders_synced_at timestamptz,
  -- Last run that also reread older orders, which change until they settle.
  add column if not exists orders_full_at timestamptz,
  -- 'reconnect' or 'refused'; null when the last run worked.
  add column if not exists orders_error text,
  -- The account has more orders than one run can read.
  add column if not exists orders_partial boolean not null default false;

create table if not exists public.tiktok_shop_order_items (
  channel_id uuid not null references public.tiktok_shop_logins(channel_id) on delete cascade,
  order_id text not null,
  line integer not null,
  ordered_at timestamptz not null,
  state text not null check (state in ('unpaid', 'pending', 'settled', 'refunded')),
  -- VIDEO, LIVE, SHOP, ... and that video's TikTok id.
  content_type text not null default '',
  content_id text not null default '',
  product_id text not null default '',
  product_name text not null default '',
  quantity integer not null default 0,
  returned integer not null default 0,
  currency text not null default '',
  -- What the creator should get (before settlement) and did get (after).
  expected numeric(20, 4),
  earned numeric(20, 4),
  primary key (channel_id, order_id, line)
);
create index if not exists tiktok_shop_order_items_time_idx on public.tiktok_shop_order_items (channel_id, ordered_at);
create index if not exists tiktok_shop_order_items_content_idx on public.tiktok_shop_order_items (channel_id, content_id);

alter table public.tiktok_shop_order_items enable row level security;
revoke all on public.tiktok_shop_order_items from public, anon, authenticated;
grant select, insert, update, delete on public.tiktok_shop_order_items to service_role;

-- Store a page of orders, replacing what was kept of the same orders.
-- p_login names the login they were read with: false when the person
-- reconnected meanwhile, so one account's orders never land under another.
create or replace function public.save_tiktok_shop_orders(p_channel uuid, p_login uuid, p_rows jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform 1 from public.tiktok_shop_logins
   where channel_id = p_channel and access_token_secret_id = p_login for update;
  if not found then
    return false;
  end if;
  delete from public.tiktok_shop_order_items
   where channel_id = p_channel
     and order_id in (select r->>'order_id' from jsonb_array_elements(p_rows) r);
  insert into public.tiktok_shop_order_items (
    channel_id, order_id, line, ordered_at, state, content_type, content_id,
    product_id, product_name, quantity, returned, currency, expected, earned)
  select p_channel, r.order_id, r.line, r.ordered_at, r.state, r.content_type, r.content_id,
         r.product_id, r.product_name, r.quantity, r.returned, r.currency, r.expected, r.earned
    from jsonb_to_recordset(p_rows) as r(
      order_id text, line integer, ordered_at timestamptz, state text, content_type text, content_id text,
      product_id text, product_name text, quantity integer, returned integer, currency text,
      expected numeric, earned numeric);
  return true;
end $$;

-- Totals: one row per currency (is_total), then one per video, and one
-- for LIVE and one for all other sources (showcase, shared links, ...). Unpaid orders don't count.
create or replace function public.tiktok_shop_sales(
  p_channels uuid[],
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_videos text[] default null
) returns table (
  is_total boolean, channel_id uuid, content_type text, content_id text, currency text,
  orders bigint, items bigint, returned bigint, expected numeric, earned numeric)
language sql stable security definer set search_path = public as $$
  with i as (
    select o.channel_id, o.order_id, o.currency, o.state, o.quantity, o.returned, o.expected, o.earned,
           case when o.content_type = 'VIDEO' then 'VIDEO' when o.content_type in ('LIVE', 'PRE_LIVE') then 'LIVE' else 'OTHER' end as content_type,
           case when o.content_type = 'VIDEO' then o.content_id else '' end as content_id
      from public.tiktok_shop_order_items o
     where o.channel_id = any(p_channels)
       and o.state <> 'unpaid'
       and (p_from is null or o.ordered_at >= p_from)
       and (p_to is null or o.ordered_at < p_to)
       and (p_videos is null or (o.content_type = 'VIDEO' and o.content_id = any(p_videos)))
  )
  select grouping(i.content_id) = 1, i.channel_id, i.content_type, i.content_id, i.currency,
         count(distinct (i.channel_id, i.order_id)),
         coalesce(sum(i.quantity), 0)::bigint,
         coalesce(sum(i.returned), 0)::bigint,
         coalesce(sum(i.expected) filter (where i.state = 'pending'), 0),
         coalesce(sum(i.earned) filter (where i.state = 'settled'), 0)
    from i
   group by grouping sets ((i.currency), (i.currency, i.channel_id, i.content_type, i.content_id))
   order by 1 desc, 6 desc, 7 desc
   limit 300;
$$;

-- Hourly per login, each at its own moment within the quarter hour.
create or replace function public.enqueue_tiktok_shop_orders()
returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'sync_shop_orders', jsonb_build_object('channel_id', l.channel_id),
         now() + random() * interval '10 minutes',
         'sync_shop_orders:' || l.channel_id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
    from public.tiktok_shop_logins l
    join public.connected_channels c on c.id = l.channel_id
   where c.status <> 'revoked'
     and (l.refresh_expires_at is null or l.refresh_expires_at > now())
     and (l.orders_tried_at is null or l.orders_tried_at < now() - interval '50 minutes')
     and not exists (
       select 1 from public.job_queue j
        where j.kind = 'sync_shop_orders'
          and j.status in ('queued', 'running')
          and j.payload->>'channel_id' = l.channel_id::text)
  on conflict (idempotency_key) do nothing;
end $$;

revoke all on function public.save_tiktok_shop_orders(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tiktok_shop_sales(uuid[], timestamptz, timestamptz, text[]) from public, anon, authenticated;
revoke all on function public.enqueue_tiktok_shop_orders() from public, anon, authenticated;
grant execute on function public.save_tiktok_shop_orders(uuid, uuid, jsonb) to service_role;
grant execute on function public.tiktok_shop_sales(uuid[], timestamptz, timestamptz, text[]) to service_role;
grant execute on function public.enqueue_tiktok_shop_orders() to service_role;

-- p306's list plus sync_shop_orders. NOT VALID: the new list only adds a
-- kind, so the rows already there need no recheck under a lock.
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars',
  'send_push', 'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment',
  'meta_subscribe', 'moderate_comment', 'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts',
  'delete_channel_post', 'send_private_reply', 'start_conversation', 'sync_mentions', 'zap_daily',
  'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post', 'sync_shop_orders'])) not valid;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'sosial-tiktok-shop-orders') then
    perform cron.unschedule('sosial-tiktok-shop-orders');
  end if;
  perform cron.schedule('sosial-tiktok-shop-orders', '*/15 * * * *', 'select public.enqueue_tiktok_shop_orders()');
end $$;

commit;

notify pgrst, 'reload schema';
