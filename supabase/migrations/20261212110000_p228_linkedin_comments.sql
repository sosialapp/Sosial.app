-- P228 · LinkedIn Company Page comments in the inbox.
--
-- LinkedIn channels that post as a Company Page (metadata.liOrgId) now sync
-- the comments on their posts and can reply as the Page (worker
-- adapters/linkedin.ts, through the Community Management API scopes the app
-- already asks for). A channel posting as the member has no comment read
-- (LinkedIn keeps that scope for select partners); its sweep returns at once.
--
-- p227's sweep bodies with 'linkedin' added to the sync_comments list.
-- Applies after p227.

create or replace function public.enqueue_unified_sync()
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id),
         now(),
         k.kind::text || ':' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.status = 'connected'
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
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id, 'on_demand', true, 'workspace_id', p_workspace),
         now(),
         k.kind::text || ':od:' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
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
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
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
