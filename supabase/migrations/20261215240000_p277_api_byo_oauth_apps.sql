-- P277 - BYO developer OAuth apps for PAYG white-label connect.
--
-- PAYG customers supply their own developer app credentials per workspace
-- and provider so the provider consent screen shows their app, not Sosial's.
-- The client id is public config; the client secret lives in Supabase Vault
-- and only its secret id is stored in this service-role-only table.

begin;

create table if not exists public.api_oauth_apps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider text not null check (provider in (
    'instagram', 'threads', 'tiktok', 'x', 'youtube', 'linkedin', 'pinterest'
  )),
  client_id text not null check (char_length(client_id) between 1 and 500),
  client_secret_secret_id uuid,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);
create index if not exists api_oauth_apps_workspace_idx
  on public.api_oauth_apps (workspace_id);

alter table public.api_oauth_apps enable row level security;
revoke all on public.api_oauth_apps from public, anon, authenticated;
grant select, insert, update, delete on public.api_oauth_apps to service_role;

drop trigger if exists trg_api_oauth_apps_touch on public.api_oauth_apps;
create trigger trg_api_oauth_apps_touch
  before update on public.api_oauth_apps
  for each row execute function public.touch_updated_at();

-- Remove the Vault secret when the app row is deleted (including workspace
-- cascade deletes).
create or replace function public.api_oauth_apps_cleanup_secret()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if old.client_secret_secret_id is not null then
    perform public.vault_delete_secret(old.client_secret_secret_id);
  end if;
  return old;
end $$;

revoke all on function public.api_oauth_apps_cleanup_secret() from public, anon, authenticated;
grant execute on function public.api_oauth_apps_cleanup_secret() to service_role;

drop trigger if exists trg_api_oauth_apps_cleanup on public.api_oauth_apps;
create trigger trg_api_oauth_apps_cleanup
  before delete on public.api_oauth_apps
  for each row execute function public.api_oauth_apps_cleanup_secret();

-- The connect session remembers which app started the flow so the callback
-- exchanges the code with the exact same credentials.
alter table public.api_connect_sessions
  add column if not exists oauth_app_id uuid references public.api_oauth_apps (id) on delete set null;
create index if not exists api_connect_sessions_oauth_app_idx
  on public.api_connect_sessions (oauth_app_id)
  where oauth_app_id is not null;

-- The connected channel remembers its app so token refresh keeps using the
-- customer's own developer app, not Sosial's.
alter table public.connected_channels
  add column if not exists oauth_app_id uuid references public.api_oauth_apps (id) on delete set null;
create index if not exists connected_channels_oauth_app_idx
  on public.connected_channels (oauth_app_id)
  where oauth_app_id is not null;

-- Expose oauth_app_id in the publish bundle for worker token refresh.
create or replace function get_publish_bundle(target_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  out jsonb;
begin
  select jsonb_build_object(
    'target', jsonb_build_object(
      'id', pt.id, 'provider', pt.provider, 'caption', pt.caption,
      'options', pt.options, 'idempotency_key', pt.idempotency_key,
      'status', pt.status, 'remote_id', pt.remote_id, 'remote_url', pt.remote_url
    ),
    'post', jsonb_build_object(
      'id', p.id, 'title', p.title, 'body', p.body, 'workspace_id', p.workspace_id
    ),
    'media', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'storage_path', ma.storage_path, 'kind', ma.kind,
          'mime_type', ma.mime_type, 'position', pm.position
        )
        order by pm.position
      )
      from post_media pm
      join media_assets ma on ma.id = pm.media_id
      where pm.post_id = p.id
    ), '[]'::jsonb),
    'channel', jsonb_build_object(
      'id', cc.id, 'provider', cc.provider, 'external_id', cc.external_id,
      'instance_url', cc.instance_url, 'metadata', cc.metadata,
      'oauth_app_id', cc.oauth_app_id
    ),
    'secrets', jsonb_build_object(
      'access_secret_id', ct.access_token_secret_id,
      'refresh_secret_id', ct.refresh_token_secret_id,
      'expires_at', ct.expires_at
    )
  )
  into out
  from post_targets pt
  join posts p on p.id = pt.post_id
  join connected_channels cc on cc.id = pt.channel_id
  left join channel_tokens ct on ct.channel_id = cc.id
  where pt.id = target_id;
  return out;
end $$;

revoke all on function public.get_publish_bundle(uuid) from public, anon, authenticated;
grant execute on function public.get_publish_bundle(uuid) to service_role;

commit;
notify pgrst, 'reload schema';
