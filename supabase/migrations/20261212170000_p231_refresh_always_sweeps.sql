-- p231: Refresh in Community always starts a sweep.
--
-- scan-now (the Refresh button, and opening the inbox) keyed its jobs per
-- channel per minute. Opening Community queued a sweep, so pressing Refresh
-- in the same minute hit that key and queued nothing: new comments and DMs
-- waited for the next press in a new minute, or the 5-minute cron.
--
-- The key is now per second. Floods are still stopped by the guard below: a
-- channel with a sweep queued or running gets no second one. A channel whose
-- sweep died is retried by a press after 10 minutes instead of an hour.
--
-- The worker (apps/worker sync.ts) reads payload.on_demand and, for a press,
-- re-reads threads whose comment count can't show a change (Threads,
-- Bluesky, Mastodon, LinkedIn) instead of waiting for their age cadence.

create or replace function public.enqueue_unified_sync_on_demand(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
begin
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

revoke all on function public.enqueue_unified_sync_on_demand(uuid) from public, anon, authenticated;
grant execute on function public.enqueue_unified_sync_on_demand(uuid) to service_role;

notify pgrst, 'reload schema';
