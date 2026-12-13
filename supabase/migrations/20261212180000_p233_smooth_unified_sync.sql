-- p233: a smooth comment and DM sync.
--
-- The 5-minute cron queued a sweep for every channel at the same instant, so
-- the worker hit every platform in one burst at :00, :05, :10... and the VPS
-- graph spiked. Now:
--
-- 1. Spread: each channel has a fixed slot inside the 5 minutes (a hash of
--    its id), and its sweep runs then. Same 5-minute rhythm, flat load.
-- 2. Webhooks first: Facebook and Instagram push new comments and DMs
--    (meta-webhook queues a sweep at once). A channel that received a
--    webhook in the last 24 hours is swept as a safety net every 30 minutes.
--    One that never did keeps the 5 minutes, so nothing is missed.
-- 3. Who is watching: a workspace where someone opened Community (web or
--    app) in the last 2 hours, or with an auto-reply rule or automatic AI
--    replies on, keeps every 5 minutes. Others are swept every 15 minutes;
--    opening Community or pressing Refresh still sweeps at once (scan-now).

alter table public.connected_channels
  add column if not exists last_webhook_at timestamptz;

alter table public.workspaces
  add column if not exists inbox_active_at timestamptz;

-- A channel's fixed second inside the 5-minute window (0-299).
create or replace function public.sync_slot(p_channel uuid)
returns integer
language sql
immutable
as $$
  select (((hashtext(p_channel::text))::bigint % 300) + 300)::integer % 300
$$;

-- Webhook stamp: meta-webhook queues jobs keyed 'wh:<kind>:<channel>:...';
-- noting the time here keeps the edge function unchanged.
create or replace function public.note_channel_webhook()
returns trigger
language plpgsql
security definer
set search_path to public as $$
begin
  update public.connected_channels
     set last_webhook_at = now()
   where id::text = new.payload->>'channel_id'
     and (last_webhook_at is null or last_webhook_at < now() - interval '1 minute');
  return new;
end;
$$;

drop trigger if exists trg_job_queue_webhook_stamp on public.job_queue;
create trigger trg_job_queue_webhook_stamp
  after insert on public.job_queue
  for each row
  when (new.idempotency_key like 'wh:%')
  execute function public.note_channel_webhook();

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
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube','linkedin'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky'))
      or (x_on and c.provider = 'x')
    )
    and (
      case
        -- Webhooks deliver: this sweep is only the safety net.
        when c.provider in ('facebook','instagram') and c.last_webhook_at > now() - interval '24 hours'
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

-- On demand (scan-now: opening Community, Refresh): as p231, and it marks the
-- workspace as watched so the cron keeps its 5-minute rhythm for 2 hours.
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

  -- A scheduled sweep waiting for its slot runs now, as a Refresh would
  -- (otherwise the guard below skips the channel and it waits up to 5 minutes).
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
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube','linkedin'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky'))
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
  public.enqueue_unified_sync_on_demand(uuid),
  public.note_channel_webhook()
from public, anon, authenticated;
grant execute on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
to service_role;

notify pgrst, 'reload schema';
