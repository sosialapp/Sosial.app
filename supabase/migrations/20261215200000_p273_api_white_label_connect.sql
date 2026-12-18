-- P273 - White-label PAYG connect sessions.
begin;

create table if not exists public.api_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  external_ref text not null,
  name text,
  created_at timestamptz not null default now(),
  unique (workspace_id, external_ref)
);
alter table public.api_profiles enable row level security;
revoke all on public.api_profiles from public, anon, authenticated;
grant select, insert, update, delete on public.api_profiles to service_role;

create table if not exists public.api_connect_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  profile_id uuid not null references public.api_profiles (id) on delete cascade,
  api_key_id uuid references public.workspace_api_keys (id) on delete set null,
  provider text not null,
  state text not null unique,
  code_verifier text,
  brand_name text,
  logo_url text,
  redirect_url text,
  status text not null default 'pending' check (status in ('pending','connected','error','expired')),
  channel_id uuid references public.connected_channels (id) on delete set null,
  error text,
  expires_at timestamptz not null default now() + interval '30 minutes',
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists api_connect_sessions_ws_idx on public.api_connect_sessions (workspace_id, created_at desc);
alter table public.api_connect_sessions enable row level security;
revoke all on public.api_connect_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.api_connect_sessions to service_role;

alter table public.connected_channels
  add column if not exists api_profile_id uuid references public.api_profiles (id) on delete set null;
create index if not exists connected_channels_api_profile_idx on public.connected_channels (api_profile_id) where api_profile_id is not null;

commit;
notify pgrst, 'reload schema';
