-- P282 - Facebook Pages in PAYG white-label hosted connect.
--
-- Facebook needs a Page picker between OAuth login and channel import.
-- The pending Page list (with Page tokens) is kept in Vault for the short
-- window between callback and pick, and deleted when the session is consumed,
-- fails, expires or is deleted.
begin;

alter table public.api_oauth_apps
  drop constraint if exists api_oauth_apps_provider_check;
alter table public.api_oauth_apps
  add constraint api_oauth_apps_provider_check check (provider in (
    'instagram', 'facebook', 'threads', 'tiktok', 'x', 'youtube', 'linkedin', 'pinterest'
  ));

alter table public.api_connect_sessions
  add column if not exists pending_pages_secret_id uuid;

create or replace function public.api_connect_sessions_cleanup_pages_secret()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.pending_pages_secret_id is not null then
      perform public.vault_delete_secret(old.pending_pages_secret_id);
    end if;
    return old;
  end if;
  if old.pending_pages_secret_id is not null
     and (new.pending_pages_secret_id is distinct from old.pending_pages_secret_id
          or new.status <> 'pending') then
    perform public.vault_delete_secret(old.pending_pages_secret_id);
    if new.pending_pages_secret_id = old.pending_pages_secret_id then
      new.pending_pages_secret_id := null;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.api_connect_sessions_cleanup_pages_secret() from public, anon, authenticated;
grant execute on function public.api_connect_sessions_cleanup_pages_secret() to service_role;

drop trigger if exists trg_api_connect_sessions_cleanup_pages on public.api_connect_sessions;
create trigger trg_api_connect_sessions_cleanup_pages
  before update or delete on public.api_connect_sessions
  for each row execute function public.api_connect_sessions_cleanup_pages_secret();

-- Mark stale pending sessions expired so their temporary Vault secrets are
-- cleaned up even when nobody revisits the connect link.
create or replace function public.expire_api_connect_sessions()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare n integer := 0;
begin
  update public.api_connect_sessions
     set status = 'expired'
   where status = 'pending'
     and expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.expire_api_connect_sessions() from public, anon, authenticated;
grant execute on function public.expire_api_connect_sessions() to service_role;

do $$ begin
  perform cron.schedule('sosial-expire-api-connect-sessions', '*/10 * * * *', 'select public.expire_api_connect_sessions()');
exception when duplicate_object then null; end $$;

commit;
notify pgrst, 'reload schema';
