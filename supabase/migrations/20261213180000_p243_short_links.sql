-- P243 · Link shortener: <site>/s/<code> sends visitors on to a long link.
--
--   short_links   one row per short link a workspace made
--     code          7 random letters and digits, unique; made by the database
--     target        the long address (http or https), up to 2048 characters
--     clicks        how many times it was opened (bots left out), counted by the server
--
-- Members of the workspace make, list and delete its short links from the
-- web app and the phone app (the Tools row on the link pages home). The
-- redirect (apps/web/src/app/s/[code]) reads with the service role through
-- short_link_open(), which counts the click and returns where to go.
--
-- The app can't pick a code or change the count: inserts always get a fresh
-- code and zero clicks, and members can't update rows (delete and make another).
-- Up to 500 short links per workspace.
--
-- Apply before deploying the web app and the mobile update that use it.

begin;

create table if not exists public.short_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  code text not null check (code ~ '^[A-Za-z0-9]{7}$'),
  target text not null check (target ~* '^https?://[^\s]+$' and char_length(target) <= 2048),
  clicks integer not null default 0 check (clicks >= 0),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_clicked_at timestamptz
);
create unique index if not exists short_links_code_key on public.short_links (code);
create index if not exists short_links_workspace_idx on public.short_links (workspace_id, created_at desc);

-- 7 random characters from A-Z, a-z, 0-9 (62^7, about 3.5 trillion), unused.
create or replace function public.short_link_code()
returns text language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  b bytea;
  v_code text;
  i int;
begin
  loop
    b := substring(uuid_send(gen_random_uuid()) from 1 for 6) || substring(uuid_send(gen_random_uuid()) from 10 for 6);
    v_code := '';
    i := 0;
    while char_length(v_code) < 7 loop
      -- 248 = 4 x 62: drop the bytes above it so every character is equally likely.
      if get_byte(b, i) < 248 then
        v_code := v_code || substr(alphabet, get_byte(b, i) % 62 + 1, 1);
      end if;
      i := i + 1;
      if i >= 12 then
        b := substring(uuid_send(gen_random_uuid()) from 1 for 6) || substring(uuid_send(gen_random_uuid()) from 10 for 6);
        i := 0;
      end if;
    end loop;
    exit when not exists (select 1 from public.short_links s where s.code = v_code);
  end loop;
  return v_code;
end $$;

-- A fresh code, no clicks, the maker, and the workspace's cap.
create or replace function public.short_link_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.code := public.short_link_code();
  new.clicks := 0;
  new.last_clicked_at := null;
  new.created_at := now();
  new.created_by := coalesce(auth.uid(), new.created_by);
  new.target := btrim(new.target);
  -- A short link to another short link would loop. The instance's own domain
  -- is not known here, so the web app checks it (lib/shortLinks cleanTarget).
  if (select count(*) from public.short_links s where s.workspace_id = new.workspace_id) >= 500 then
    raise exception 'short_link_limit: a workspace keeps up to 500 short links' using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists short_link_check on public.short_links;
create trigger short_link_check before insert on public.short_links
  for each row execute function public.short_link_check();

-- The redirect: count the click (unless it's a bot) and say where to go.
create or replace function public.short_link_open(p_code text, p_count boolean default true)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_target text;
begin
  if p_code !~ '^[A-Za-z0-9]{7}$' then
    return null;
  end if;
  if p_count then
    update public.short_links set clicks = clicks + 1, last_clicked_at = now()
      where code = p_code returning target into v_target;
  else
    select target into v_target from public.short_links where code = p_code;
  end if;
  return v_target;
end $$;

alter table public.short_links enable row level security;
drop policy if exists short_links_member_read on public.short_links;
create policy short_links_member_read on public.short_links
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists short_links_member_insert on public.short_links;
create policy short_links_member_insert on public.short_links
  for insert to authenticated with check (public.is_workspace_member(workspace_id));
drop policy if exists short_links_member_delete on public.short_links;
create policy short_links_member_delete on public.short_links
  for delete to authenticated using (public.is_workspace_member(workspace_id));

revoke all on public.short_links from anon, authenticated;
grant select, insert, delete on public.short_links to authenticated;
grant select, insert, update, delete on public.short_links to service_role;

revoke all on function public.short_link_code() from public, anon, authenticated;
revoke all on function public.short_link_check() from public, anon, authenticated;
revoke all on function public.short_link_open(text, boolean) from public, anon, authenticated;
grant execute on function public.short_link_open(text, boolean) to service_role;

notify pgrst, 'reload schema';

commit;
