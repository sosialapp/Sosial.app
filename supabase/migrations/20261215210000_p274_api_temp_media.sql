-- P274 - Temporary PAYG media uploads with automatic expiry cleanup.
begin;

create table if not exists public.api_temp_media (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  api_key_id uuid references public.workspace_api_keys (id) on delete set null,
  kind text not null check (kind in ('image','video')),
  mime_type text not null,
  byte_size bigint not null check (byte_size > 0),
  storage_path text not null,
  expires_at timestamptz not null default now() + interval '7 days',
  created_at timestamptz not null default now()
);
create index if not exists api_temp_media_ws_idx on public.api_temp_media (workspace_id, created_at desc);
create index if not exists api_temp_media_expires_idx on public.api_temp_media (expires_at);
alter table public.api_temp_media enable row level security;
revoke all on public.api_temp_media from public, anon, authenticated;
grant select, insert, update, delete on public.api_temp_media to service_role;

create or replace function public.enqueue_expired_api_temp_media()
returns integer
language plpgsql security definer set search_path = public as $$
declare n integer := 0;
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'cleanup_media', jsonb_build_object('api_temp_media_id', m.id), now(), 'cleanup_api_temp:' || m.id::text
  from public.api_temp_media m
  where m.expires_at <= now()
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

do $$ begin
  perform cron.schedule('sosial-enqueue-api-temp-cleanup', '25 * * * *', 'select public.enqueue_expired_api_temp_media()');
exception when duplicate_object then null; end $$;

revoke all on function public.enqueue_expired_api_temp_media() from public, anon, authenticated;
grant execute on function public.enqueue_expired_api_temp_media() to service_role;

commit;
notify pgrst, 'reload schema';
