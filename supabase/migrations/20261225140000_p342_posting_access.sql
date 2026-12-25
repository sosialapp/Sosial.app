-- p342: posting follows the channels a teammate has in Team, like chats (p339)
-- and comments (p341). Owners, admins and teammates with all channels are not
-- affected, and neither is the server itself (no signed-in person): a post
-- that is already scheduled still goes out. The calendar stays readable.
--
-- The text starts with POST_LIMIT because the web and the installed phone apps
-- already show what follows it, and the phone then marks that channel Failed.

create or replace function public.post_channel_locked(p_channel uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and p_channel is not null
     and not public.member_can_use_channel(auth.uid(), p_channel);
$$;

-- True when this post is waiting to go out on a channel the person cannot use.
create or replace function public.post_waits_on_locked_channel(p_post uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.posts p
      join public.post_targets t on t.post_id = p.id
     where p.id = p_post and t.status in ('queued', 'needs_approval', 'publishing')
       and public.post_channel_locked(t.channel_id));
$$;

revoke all on function public.post_channel_locked(uuid) from public, anon, authenticated;
revoke all on function public.post_waits_on_locked_channel(uuid) from public, anon, authenticated;

create or replace function public.enforce_post_target_access()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or new.channel_id is null then return new; end if;
  if tg_op = 'INSERT' then
    -- A Failed row never goes out: it only shows why the channel was refused.
    if new.status = 'failed' and coalesce(new.remote_id, '') = '' then return new; end if;
    -- Saving again (upsert): the update below decides.
    if exists (select 1 from post_targets t where t.post_id = new.post_id and t.channel_id = new.channel_id) then
      return new;
    end if;
  elsif new.channel_id = old.channel_id and new.post_id = old.post_id
    and (coalesce(new.remote_id, '') = '' or new.remote_id is not distinct from old.remote_id)
    and (new.status not in ('queued', 'needs_approval', 'publishing')
         or (new.status, new.scheduled_at, new.caption, new.format, new.options)
            is not distinct from (old.status, old.scheduled_at, old.caption, old.format, old.options)) then
    -- Nothing that reaches the network: back to draft, or the same post again.
    return new;
  end if;
  if public.post_channel_locked(new.channel_id) then
    raise exception 'POST_LIMIT: You do not have access to this channel. Ask an owner or admin of your team.'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists post_targets_access on public.post_targets;
create trigger post_targets_access before insert or update on public.post_targets
  for each row execute function public.enforce_post_target_access();

-- The text, time and media of a post waiting on a channel they cannot use.
create or replace function public.enforce_post_edit_access()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.post_waits_on_locked_channel(new.id) then
    raise exception 'POST_LIMIT: This post goes to a channel you do not have access to. Ask an owner or admin of your team.'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists posts_access on public.posts;
create trigger posts_access before update on public.posts
  for each row
  when (new.body is distinct from old.body or new.title is distinct from old.title
        or (new.scheduled_at is not null and new.scheduled_at is distinct from old.scheduled_at))
  execute function public.enforce_post_edit_access();

create or replace function public.enforce_post_media_access()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  -- Deleting a whole post takes its media along: the post is gone by then, so
  -- it no longer counts as waiting.
  if (tg_op <> 'INSERT' and public.post_waits_on_locked_channel(old.post_id))
     or (tg_op <> 'DELETE' and public.post_waits_on_locked_channel(new.post_id)) then
    raise exception 'POST_LIMIT: This post goes to a channel you do not have access to. Ask an owner or admin of your team.'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists post_media_access on public.post_media;
create trigger post_media_access before insert or update or delete on public.post_media
  for each row execute function public.enforce_post_media_access();
