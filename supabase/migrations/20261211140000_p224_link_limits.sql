-- P224 · Link-in-bio growth: more pages per plan, short names for Ultimate.
--
--   plan_limits.link_pages   free 2 · solo 5 · team 15 · business 50 · ultimate unlimited
--
-- Three-character handles (aaa, abc, 999, ...) are the short, memorable ones.
-- They are reserved for Ultimate: a page may only be created with one, or
-- renamed to one, when its workspace is on Ultimate. Existing pages keep
-- their address if a workspace later moves to a smaller plan (the rule only
-- runs when the handle is set or changed). A premium handle that a workspace
-- actually bought stays usable.
--
-- The app mirrors these in apps/web/src/lib/linkPage.ts (LINK_PAGE_LIMITS,
-- handleProblem) and src/utils/profileLinkFormat.ts. CHANGE TOGETHER.

update public.plan_limits set link_pages = case plan
  when 'free' then 2
  when 'solo' then 5
  when 'team' then 15
  when 'business' then 50
  else null
end;

-- Same as p194, plus the short-handle rule.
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
  return new;
end $$;
