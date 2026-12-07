-- P207 · X inbox switch.
--
-- p138 made X publishing and analytics only, because X bills every post and
-- DM its API returns. That stays the rule on the hosted service. Self-hosted installs
-- pay X themselves and can turn the X inbox (DMs, replies, mentions) back on
-- with one row in private.integration_keys, written by selfhost/setup.sql
-- from X_INBOX in selfhost/.env (never set on the hosted service):
--   insert into private.integration_keys (name, value) values ('x_inbox', 'true');
--
-- The worker (X_INBOX=1), the web app (X_INBOX=1) and the reply-comment /
-- inbox-send edge functions (public.x_inbox_enabled()) read the same switch.
-- With it off these functions behave exactly like p138's.

create or replace function public.x_inbox_enabled()
returns boolean
language sql security definer stable set search_path = public, private as $$
  select exists (
    select 1 from private.integration_keys
    where name = 'x_inbox' and lower(value) in ('true', '1', 'yes')
  );
$$;
revoke all on function public.x_inbox_enabled() from public, anon;
grant execute on function public.x_inbox_enabled() to authenticated, service_role;

-- p138's bodies, with X added to both provider lists when the switch is on.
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
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube'))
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
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube'))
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
