-- P332 - TikTok Shop seller logins.
-- A seller approves their shop once per team, so Sosial can read clicks and
-- sales of the videos that link its products. Separate from the creator login
-- (p330): another TikTok page, another token, and it belongs to the team, not
-- to one TikTok channel. The numbers are read from TikTok when a page asks for
-- them and never stored. Tokens live in Vault. Service role only.
begin;

create table if not exists public.tiktok_shop_sellers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  open_id text not null,
  -- [{"id", "name", "region", "cipher"}]: a cross-border seller has several.
  shops jsonb not null default '[]',
  scopes text[] not null default '{}',
  access_token_secret_id uuid not null,
  refresh_token_secret_id uuid not null,
  expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  -- Short lease so two requests never refresh the same login together.
  refreshing_until timestamptz,
  connected_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, open_id)
);

alter table public.tiktok_shop_sellers enable row level security;
revoke all on public.tiktok_shop_sellers from public, anon, authenticated;
grant select, insert, update, delete on public.tiktok_shop_sellers to service_role;

-- A started login is for one channel (creator) or one team (seller).
alter table public.tiktok_shop_auth_states alter column channel_id drop not null;
alter table public.tiktok_shop_auth_states
  add column if not exists workspace_id uuid references public.workspaces(id) on delete cascade;
alter table public.tiktok_shop_auth_states drop constraint if exists tiktok_shop_auth_states_one_target;
alter table public.tiktok_shop_auth_states add constraint tiktok_shop_auth_states_one_target
  check (num_nonnulls(channel_id, workspace_id) = 1);

-- p330's function deletes the row's two Vault secrets.
drop trigger if exists tiktok_shop_sellers_drop_secrets on public.tiktok_shop_sellers;
create trigger tiktok_shop_sellers_drop_secrets
  after delete on public.tiktok_shop_sellers
  for each row execute function public.tiktok_shop_login_drop_secrets();

-- Save a seller login, replacing the team's earlier one for the same seller.
create or replace function public.save_tiktok_shop_seller(
  p_workspace uuid,
  p_user uuid,
  p_open_id text,
  p_shops jsonb,
  p_scopes text[],
  p_access text,
  p_refresh text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := gen_random_uuid();
begin
  -- Two callbacks for one team wait for each other here.
  perform 1 from public.workspaces where id = p_workspace for update;
  if not found then
    raise exception 'workspace_gone';
  end if;
  delete from public.tiktok_shop_sellers where workspace_id = p_workspace and open_id = p_open_id;
  insert into public.tiktok_shop_sellers (
    id, workspace_id, open_id, shops, scopes, access_token_secret_id, refresh_token_secret_id,
    expires_at, refresh_expires_at, connected_by
  ) values (
    v_id, p_workspace, p_open_id, coalesce(p_shops, '[]'), coalesce(p_scopes, '{}'),
    public.vault_create_secret(p_access, 'ttseller/' || v_id || '/access', 'TikTok Shop seller access token'),
    public.vault_create_secret(p_refresh, 'ttseller/' || v_id || '/refresh', 'TikTok Shop seller refresh token'),
    p_expires_at, p_refresh_expires_at, p_user
  );
end $$;

-- True for the one caller that may refresh now.
create or replace function public.claim_tiktok_shop_seller_refresh(p_seller uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.tiktok_shop_sellers
     set refreshing_until = now() + interval '30 seconds'
   where id = p_seller
     and (refreshing_until is null or refreshing_until < now());
  return found;
end $$;

-- Store refreshed tokens. Connecting again makes a new row, so a refresh of
-- the old one finds nothing.
create or replace function public.rotate_tiktok_shop_seller(
  p_seller uuid,
  p_access text,
  p_refresh text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_access uuid;
  v_refresh uuid;
begin
  update public.tiktok_shop_sellers
     set expires_at = p_expires_at,
         refresh_expires_at = coalesce(p_refresh_expires_at, refresh_expires_at),
         refreshing_until = null,
         updated_at = now()
   where id = p_seller
   returning access_token_secret_id, refresh_token_secret_id into v_access, v_refresh;
  if v_access is null then
    return false;
  end if;
  perform public.vault_update_secret(v_access, p_access);
  if coalesce(p_refresh, '') <> '' then
    perform public.vault_update_secret(v_refresh, p_refresh);
  end if;
  return true;
end $$;

revoke all on function public.save_tiktok_shop_seller(uuid, uuid, text, jsonb, text[], text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.claim_tiktok_shop_seller_refresh(uuid) from public, anon, authenticated;
revoke all on function public.rotate_tiktok_shop_seller(uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.save_tiktok_shop_seller(uuid, uuid, text, jsonb, text[], text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.claim_tiktok_shop_seller_refresh(uuid) to service_role;
grant execute on function public.rotate_tiktok_shop_seller(uuid, text, text, timestamptz, timestamptz) to service_role;

commit;

notify pgrst, 'reload schema';
