-- P330 - TikTok Shop logins.
-- A TikTok channel can also keep the same account's TikTok Shop (creator)
-- login, used to list its products and later to post with a shop link. Like
-- the photo login (p310) it is not a channel of its own: it hangs off the
-- TikTok channel and goes when that channel is disconnected or deleted.
-- Tokens live in Vault; the row only keeps their ids. Service role only.
begin;

create table if not exists public.tiktok_shop_logins (
  channel_id uuid primary key references public.connected_channels(id) on delete cascade,
  open_id text not null,
  username text,
  avatar_url text,
  -- TIKTOK_SHOP_CREATOR, TIKTOK_MARKETING_ACCOUNT or TIKTOK_SHOP_OFFICIAL_ACCOUNT.
  account_type text,
  -- Country the account sells in.
  region text,
  permissions text[] not null default '{}',
  scopes text[] not null default '{}',
  access_token_secret_id uuid not null,
  refresh_token_secret_id uuid not null,
  expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  -- Short lease so two requests never refresh the same login together.
  refreshing_until timestamptz,
  connected_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.tiktok_shop_logins enable row level security;
revoke all on public.tiktok_shop_logins from public, anon, authenticated;
grant select, insert, update, delete on public.tiktok_shop_logins to service_role;

-- One row per started login. The callback deletes it as it reads it, so a
-- return address works once, for the person and channel that started it.
create table if not exists public.tiktok_shop_auth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists tiktok_shop_auth_states_expires_idx on public.tiktok_shop_auth_states (expires_at);

alter table public.tiktok_shop_auth_states enable row level security;
revoke all on public.tiktok_shop_auth_states from public, anon, authenticated;
grant select, insert, update, delete on public.tiktok_shop_auth_states to service_role;

-- The tokens go with the row, however it goes (disconnect, channel purge,
-- account deletion).
create or replace function public.tiktok_shop_login_drop_secrets()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.vault_delete_secret(old.access_token_secret_id);
  perform public.vault_delete_secret(old.refresh_token_secret_id);
  return null;
end $$;
revoke all on function public.tiktok_shop_login_drop_secrets() from public, anon, authenticated;

drop trigger if exists tiktok_shop_logins_drop_secrets on public.tiktok_shop_logins;
create trigger tiktok_shop_logins_drop_secrets
  after delete on public.tiktok_shop_logins
  for each row execute function public.tiktok_shop_login_drop_secrets();

-- Disconnecting a TikTok channel keeps its row (status revoked), so the
-- cascade above does not run: drop the Shop login here.
create or replace function public.tiktok_shop_login_on_revoke()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.tiktok_shop_logins where channel_id = new.id;
  return null;
end $$;
revoke all on function public.tiktok_shop_login_on_revoke() from public, anon, authenticated;

drop trigger if exists connected_channels_drop_shop_login on public.connected_channels;
create trigger connected_channels_drop_shop_login
  after update of status on public.connected_channels
  for each row when (new.status = 'revoked' and old.status is distinct from new.status)
  execute function public.tiktok_shop_login_on_revoke();

-- Save a new login, replacing the channel's earlier one, in one transaction.
create or replace function public.save_tiktok_shop_login(
  p_channel uuid,
  p_user uuid,
  p_open_id text,
  p_username text,
  p_avatar_url text,
  p_account_type text,
  p_region text,
  p_permissions text[],
  p_scopes text[],
  p_access text,
  p_refresh text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_access uuid;
  v_refresh uuid;
begin
  -- Two callbacks for one channel wait for each other here. Also refuses a
  -- channel disconnected while the person was on TikTok's page.
  perform 1 from public.connected_channels where id = p_channel and status <> 'revoked' for update;
  if not found then
    raise exception 'channel_gone';
  end if;
  delete from public.tiktok_shop_logins where channel_id = p_channel;
  v_access := public.vault_create_secret(p_access, 'ttshop/' || p_channel || '/access', 'TikTok Shop access token');
  v_refresh := public.vault_create_secret(p_refresh, 'ttshop/' || p_channel || '/refresh', 'TikTok Shop refresh token');
  insert into public.tiktok_shop_logins (
    channel_id, open_id, username, avatar_url, account_type, region, permissions, scopes,
    access_token_secret_id, refresh_token_secret_id, expires_at, refresh_expires_at, connected_by
  ) values (
    p_channel, p_open_id, p_username, p_avatar_url, p_account_type, p_region,
    coalesce(p_permissions, '{}'), coalesce(p_scopes, '{}'),
    v_access, v_refresh, p_expires_at, p_refresh_expires_at, p_user
  );
end $$;

-- True for the one caller that may refresh now.
create or replace function public.claim_tiktok_shop_refresh(p_channel uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.tiktok_shop_logins
     set refreshing_until = now() + interval '30 seconds'
   where channel_id = p_channel
     and (refreshing_until is null or refreshing_until < now());
  return found;
end $$;

-- Store refreshed tokens. p_access_secret_id names the login that was
-- refreshed: if the person reconnected meanwhile, the new one is left alone.
create or replace function public.rotate_tiktok_shop_login(
  p_channel uuid,
  p_access_secret_id uuid,
  p_access text,
  p_refresh text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_refresh uuid;
begin
  update public.tiktok_shop_logins
     set expires_at = p_expires_at,
         refresh_expires_at = coalesce(p_refresh_expires_at, refresh_expires_at),
         refreshing_until = null,
         updated_at = now()
   where channel_id = p_channel and access_token_secret_id = p_access_secret_id
   returning refresh_token_secret_id into v_refresh;
  if v_refresh is null then
    return false;
  end if;
  perform public.vault_update_secret(p_access_secret_id, p_access);
  if coalesce(p_refresh, '') <> '' then
    perform public.vault_update_secret(v_refresh, p_refresh);
  end if;
  return true;
end $$;

revoke all on function public.save_tiktok_shop_login(uuid, uuid, text, text, text, text, text, text[], text[], text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.claim_tiktok_shop_refresh(uuid) from public, anon, authenticated;
revoke all on function public.rotate_tiktok_shop_login(uuid, uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.save_tiktok_shop_login(uuid, uuid, text, text, text, text, text, text[], text[], text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.claim_tiktok_shop_refresh(uuid) to service_role;
grant execute on function public.rotate_tiktok_shop_login(uuid, uuid, text, text, timestamptz, timestamptz) to service_role;

commit;

notify pgrst, 'reload schema';
