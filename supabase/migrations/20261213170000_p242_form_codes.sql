-- P242 · Form pages get a random address: <site>/f/<code>.
--
--   link_pages.form_code   8 random letters and digits (A-Z, a-z, 0-9), unique.
--
-- A form page (profile.kind = 'form') is shared as <site>/f/<code>
-- instead of <site>/@handle, so its address says nothing about who made
-- it and can't be guessed. Every page gets a code (a links page can be
-- switched to a form later); only form pages are served at /f/<code>.
--
-- Old links keep working: the web app sends <site>/@handle of a form page
-- on to its /f/<code> address. Existing pages get their code here (backfill).
--
-- The code is made by the database and can't be picked or changed by the
-- app: inserts always get a fresh one, updates keep the old one.
--
-- Apply before deploying the web app and the mobile update that read it.
-- One transaction, so no page is made without a code while it runs.

begin;

create or replace function public.link_form_code()
returns text language plpgsql volatile set search_path = public as $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  b bytea;
  code text;
  i int;
begin
  loop
    -- 12 random bytes from two v4 uuids (skipping their fixed version and variant bytes).
    b := substring(uuid_send(gen_random_uuid()) from 1 for 6) || substring(uuid_send(gen_random_uuid()) from 10 for 6);
    code := '';
    i := 0;
    while char_length(code) < 8 loop
      -- 248 = 4 x 62: drop the bytes above it so every character is equally likely.
      if get_byte(b, i) < 248 then
        code := code || substr(alphabet, get_byte(b, i) % 62 + 1, 1);
      end if;
      i := i + 1;
      if i >= 12 then
        b := substring(uuid_send(gen_random_uuid()) from 1 for 6) || substring(uuid_send(gen_random_uuid()) from 10 for 6);
        i := 0;
      end if;
    end loop;
    exit when not exists (select 1 from public.link_pages p where p.form_code = code);
  end loop;
  return code;
end $$;

alter table public.link_pages add column if not exists form_code text;

-- Backfill: every existing page gets its own code.
update public.link_pages set form_code = public.link_form_code() where form_code is null;

alter table public.link_pages alter column form_code set not null;
alter table public.link_pages drop constraint if exists link_pages_form_code_check;
alter table public.link_pages add constraint link_pages_form_code_check check (form_code ~ '^[A-Za-z0-9]{8}$');
create unique index if not exists link_pages_form_code_key on public.link_pages (form_code);

-- The database owns the code: a fresh one on insert, the same one forever after.
create or replace function public.link_page_form_code()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.form_code := public.link_form_code();
  else
    new.form_code := old.form_code;
  end if;
  return new;
end $$;

drop trigger if exists link_page_form_code on public.link_pages;
create trigger link_page_form_code
  before insert or update on public.link_pages
  for each row execute function public.link_page_form_code();

revoke all on function public.link_form_code() from public, anon, authenticated;
revoke all on function public.link_page_form_code() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
