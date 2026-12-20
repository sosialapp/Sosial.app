-- P310 - TikTok Business photo posts use the account's regular TikTok login.
-- TikTok's Business API refuses photo publishes, so a TikTok channel (which
-- connects through TikTok Business) also keeps the same account's regular
-- TikTok login, used for photos only. It is not a channel of its own: it
-- hangs off the Business channel and goes when that channel goes.
-- Tokens live in Vault; this row only keeps their ids. Service role only.
create table if not exists public.tiktok_photo_logins (
  channel_id uuid primary key references public.connected_channels(id) on delete cascade,
  open_id text not null,
  display_name text,
  access_token_secret_id uuid,
  refresh_token_secret_id uuid,
  expires_at timestamptz,
  refresh_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.tiktok_photo_logins enable row level security;
revoke all on public.tiktok_photo_logins from anon, authenticated;
grant all on public.tiktok_photo_logins to service_role;
