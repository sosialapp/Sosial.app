-- P229 · Link pages: the owner's own share preview (Open Graph).
--
--   link_pages.profile.share  { title?, desc?, media_id? }
--
-- What a link to <site>/@handle shows when it is pasted into WhatsApp,
-- Facebook, X, LinkedIn or Telegram: a picture (1200 x 630 suggested), a
-- title and a short description. Anything not set falls back to the page's
-- name, bio and profile picture, as before. It lives in link_pages.profile
-- (cleaned by apps/web/src/lib/linkProfile.ts cleanProfile), so the release
-- snapshot carries it with no change to the publish functions.
--
-- The profile cap goes from 1 KB to 4 KB to make room, and the share picture
-- must be the workspace's own file, like the cover.

alter table public.link_pages drop constraint if exists link_pages_profile_check;
alter table public.link_pages
  add constraint link_pages_profile_check
  check (jsonb_typeof(profile) = 'object' and pg_column_size(profile) <= 4096);

-- Same as p224, plus the share picture check.
create or replace function public.link_page_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_renamed boolean;
begin
  new.handle := lower(new.handle);
  if tg_op = 'INSERT' then
    v_renamed := true;
  else
    v_renamed := new.handle is distinct from old.handle;
  end if;
  if new.handle = any (array[
    'admin', 'api', 'app', 'auth', 'billing', 'blog', 'compare', 'dashboard', 'docs', 'help', 'login',
    'logout', 'post', 'pricing', 'privacy', 'profile', 'settings', 'signup', 'sosial', 'support',
    'team', 'terms', 'www', 'mail', 'status', 'about', 'features', 'resources', 'answers', 'official', 'go'
  ]) then
    raise exception 'handle_reserved: that name is reserved' using errcode = 'check_violation';
  end if;
  -- A premium handle (p194) only for the workspace that bought it.
  if v_renamed and exists (
    select 1 from public.premium_handles h
    where h.handle = new.handle and not (h.status = 'sold' and h.sold_to = new.workspace_id)
  ) then
    raise exception 'handle_premium: that handle is for sale' using errcode = 'check_violation';
  end if;
  -- Three characters is the reserved short space: Ultimate only. A bought
  -- premium short handle stays with its buyer.
  if v_renamed and char_length(new.handle) = 3
     and public.workspace_plan(new.workspace_id) <> 'ultimate'
     and not exists (
       select 1 from public.premium_handles h
       where h.handle = new.handle and h.status = 'sold' and h.sold_to = new.workspace_id
     ) then
    raise exception 'handle_ultimate: 3-character names are reserved for Ultimate' using errcode = 'check_violation';
  end if;
  if public.workspace_plan(new.workspace_id) = 'free' then
    new.show_branding := true;
  end if;
  if new.avatar_media_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.avatar_media_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.profile -> 'cover' ->> 'media_id' is not null and not exists (
    select 1 from public.media_assets m
    where m.id::text = new.profile -> 'cover' ->> 'media_id' and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  -- The share picture (p229) must be this workspace's file too.
  if new.profile -> 'share' ->> 'media_id' is not null and not exists (
    select 1 from public.media_assets m
    where m.id::text = new.profile -> 'share' ->> 'media_id' and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  return new;
end $$;
