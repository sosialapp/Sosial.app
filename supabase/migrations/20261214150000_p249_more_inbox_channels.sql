-- p249 · Comments and messages on more channels (Phase 2 of the superapp plan).
--
-- New inbox adapters in the worker (apps/worker/src/adapters):
--   telegram   bot private chats (DMs) + comments in the channel's linked
--              discussion group. The Bot API keeps no history, so the
--              telegram-webhook edge function writes rows as they arrive; the
--              sweep only registers the webhook and checks the setup.
--   vk         wall comments + community messages (vk-callback edge function
--              queues a sweep when VK pushes an event)
--   wordpress  comments (/wp/v2/comments), read and reply
--   hashnode   comments and replies (GraphQL)
--   devto      comments, read only (DEV has no comment write API)
--   gmb        Google Business reviews, read and reply, stars in comments.rating
--
-- 1. comments.rating: stars (1-5) on Google reviews. The web and app inboxes
--    already draw them; the AI reply prompt already reads them.
-- 2. telegram_threads: which channel post a discussion-group thread belongs
--    to. Telegram copies each channel post into the group (an automatic
--    forward); comments reply to that copy, so the webhook needs the copy's
--    id -> post id map to file a comment under the right post.
-- 3. enqueue_unified_sync / _on_demand: the new providers join the sweep
--    lists. Bodies are p233's with the lists widened and Telegram treated
--    like a webhook provider (its sweep is only a setup check).
--
-- Does not touch job_queue_kind_check: the new channels reuse sync_inbox,
-- sync_comments, send_message and reply_comment.

alter table public.comments
  add column if not exists rating smallint
    check (rating is null or rating between 1 and 5);

create table if not exists public.telegram_threads (
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  chat_id text not null,
  thread_id text not null,
  post_id text not null,
  created_at timestamptz not null default now(),
  primary key (channel_id, chat_id, thread_id)
);

-- Service role only (the webhook); nothing in the apps reads it.
alter table public.telegram_threads enable row level security;
revoke all on public.telegram_threads from anon, authenticated;

create or replace function public.enqueue_unified_sync()
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
  -- Which 5-minute run this is; channels on a slower rhythm take every 3rd / 6th.
  cyc bigint := floor(extract(epoch from now()) / 300)::bigint;
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id),
         now() + make_interval(secs => public.sync_slot(c.id)),
         k.kind::text || ':' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky','telegram','vk'))
      or (x_on and c.provider = 'x')
    )
    and (
      case
        -- Telegram rows arrive through its webhook; the sweep is a setup check.
        when c.provider = 'telegram'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        -- Webhooks deliver: this sweep is only the safety net.
        when c.provider in ('facebook','instagram','vk') and c.last_webhook_at > now() - interval '24 hours'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        -- Someone is looking, or replies go out on their own: keep it quick.
        when w.inbox_active_at > now() - interval '2 hours'
          or exists (
            select 1 from public.auto_reply_rules r
            left join public.auto_reply_settings s on s.workspace_id = r.workspace_id
            where r.workspace_id = c.workspace_id and r.enabled and coalesce(s.paused, false) = false
          )
          or exists (
            select 1 from public.ai_reply_settings a
            where a.workspace_id = c.workspace_id and a.enabled and a.mode = 'auto'
          )
          then true
        else (cyc + public.sync_slot(c.id)) % 3 = 0
      end
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;

create or replace function public.enqueue_unified_sync_on_demand(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
begin
  update public.workspaces
     set inbox_active_at = now()
   where id = p_workspace
     and (inbox_active_at is null or inbox_active_at < now() - interval '1 minute');

  update public.job_queue j
     set run_at = now(),
         payload = j.payload || jsonb_build_object('on_demand', true, 'workspace_id', p_workspace)
    from public.connected_channels c
   where c.workspace_id = p_workspace
     and j.payload->>'channel_id' = c.id::text
     and j.kind in ('sync_inbox', 'sync_comments')
     and j.status = 'queued'
     and j.run_at > now();

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id, 'on_demand', true, 'workspace_id', p_workspace),
         now(),
         k.kind::text || ':od:' || c.id::text || ':' || to_char(clock_timestamp(), 'YYYY-MM-DD-HH24-MI-SS')
  from public.connected_channels c
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.workspace_id = p_workspace
    and c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky','telegram','vk'))
      or (x_on and c.provider = 'x')
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '10 minutes')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;

revoke all on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
from public, anon, authenticated;
grant execute on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
to service_role;

notify pgrst, 'reload schema';
