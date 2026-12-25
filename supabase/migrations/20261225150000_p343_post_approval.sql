-- p343: a teammate (role "member") cannot put a post out without approval.
-- The web screens already asked for it, but the database did not, and the
-- phone app treated everyone as the owner, so a teammate's post could go
-- straight out. Now it goes to Approvals instead, whatever sent it.
--
-- Owners and admins are not affected, and neither is the server itself (no
-- signed-in person). A post that is already approved keeps its place: the
-- teammate may move its time, but new text, media, options or channels send it
-- back to Approvals.

create or replace function public.post_needs_approval(p_workspace uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and exists (select 1 from public.workspace_members m
                  where m.workspace_id = p_workspace and m.user_id = auth.uid()
                    and m.status = 'active' and m.role = 'member')
     and not exists (select 1 from public.workspaces w
                      where w.id = p_workspace and w.owner_id = auth.uid());
$$;
revoke all on function public.post_needs_approval(uuid) from public, anon, authenticated;

-- 1. The post itself.
create or replace function public.enforce_post_approval()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_changed boolean;
begin
  if not public.post_needs_approval(new.workspace_id) then return new; end if;
  if tg_op = 'INSERT' then
    -- Saving again (upsert): the update below decides.
    if new.status in ('queued', 'publishing')
       and not exists (select 1 from posts p where p.client_id = new.client_id) then
      new.status := 'approval';
    end if;
    return new;
  end if;
  v_changed := new.body is distinct from old.body or new.title is distinct from old.title;
  if new.status in ('queued', 'publishing') then
    if v_changed or old.status not in ('queued', 'publishing') then
      new.status := 'approval';
    end if;
  elsif v_changed and exists (select 1 from post_targets t where t.post_id = new.id and t.status = 'queued') then
    new.status := 'approval';
  end if;
  return new;
end $$;

drop trigger if exists posts_approval on public.posts;
create trigger posts_approval before insert or update on public.posts
  for each row execute function public.enforce_post_approval();

-- Nothing stays queued on a post that went back to Approvals.
create or replace function public.hold_targets_for_approval()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.post_needs_approval(new.workspace_id) then
    update post_targets set status = 'needs_approval' where post_id = new.id and status = 'queued';
  end if;
  return null;
end $$;

drop trigger if exists posts_approval_hold on public.posts;
create trigger posts_approval_hold after update on public.posts
  for each row when (new.status = 'approval' and old.status is distinct from new.status)
  execute function public.hold_targets_for_approval();

-- 2. Each channel of the post. The channel's own team decides, so a post kept
-- in another team cannot be used to reach it.
create or replace function public.enforce_target_approval()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_post_ws uuid;
  v_by uuid;
begin
  if auth.uid() is null or new.channel_id is null then return new; end if;
  select workspace_id into v_ws from connected_channels where id = new.channel_id;
  if not public.post_needs_approval(v_ws) then return new; end if;

  select workspace_id, created_by into v_post_ws, v_by from posts where id = new.post_id;
  if tg_op = 'INSERT' and (v_post_ws is distinct from v_ws or v_by is distinct from auth.uid()) then
    raise exception 'POST_LIMIT: Only the person who made this post, an owner or an admin can change it.'
      using errcode = '42501';
  end if;

  if new.status not in ('queued', 'publishing') then return new; end if;
  if tg_op = 'INSERT' then
    -- Saving again (upsert): the update below decides.
    if exists (select 1 from post_targets t where t.post_id = new.post_id and t.channel_id = new.channel_id) then
      return new;
    end if;
  elsif old.status in ('queued', 'publishing')
    and (new.post_id, new.channel_id, new.caption, new.format, new.options)
        is not distinct from (old.post_id, old.channel_id, old.caption, old.format, old.options) then
    -- Already approved and the same post: only its time may differ.
    return new;
  end if;
  new.status := 'needs_approval';
  return new;
end $$;

-- Runs after post_targets_access (p342): triggers go in name order.
drop trigger if exists post_targets_approval on public.post_targets;
create trigger post_targets_approval before insert or update on public.post_targets
  for each row execute function public.enforce_target_approval();

-- The post and its request follow the channel, so owners and admins see it.
create or replace function public.sync_target_approval()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
begin
  if auth.uid() is null then return null; end if;
  select workspace_id into v_ws from posts where id = new.post_id;
  if v_ws is null then return null; end if;
  if new.status = 'needs_approval' then
    if public.post_needs_approval(v_ws) then
      update posts set status = 'approval' where id = new.post_id and status <> 'approval';
      if not exists (select 1 from approvals a where a.post_id = new.post_id and a.status = 'pending') then
        insert into approvals (post_id, workspace_id, requested_by, status)
        values (new.post_id, v_ws, auth.uid(), 'pending');
      end if;
    end if;
  elsif tg_op = 'UPDATE' and old.status = 'needs_approval' and new.status = 'queued' then
    -- Approved on the phone, which never closed the request.
    update approvals set status = 'approved', decided_by = auth.uid(), decided_at = now()
     where post_id = new.post_id and status = 'pending';
  end if;
  return null;
end $$;

drop trigger if exists post_targets_approval_sync on public.post_targets;
create trigger post_targets_approval_sync after insert or update on public.post_targets
  for each row when (new.status in ('needs_approval', 'queued'))
  execute function public.sync_target_approval();

-- 3. Media: swapping the picture of an approved post is a new post.
create or replace function public.enforce_media_approval()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_post uuid;
  v_ws uuid;
  v_by uuid;
begin
  if auth.uid() is null then return null; end if;
  foreach v_post in array array[case when tg_op <> 'INSERT' then old.post_id end,
                                case when tg_op <> 'DELETE' then new.post_id end] loop
    continue when v_post is null;
    -- A post being deleted is gone by now, and its media may go with it.
    select workspace_id, created_by into v_ws, v_by from posts where id = v_post;
    continue when not found or not public.post_needs_approval(v_ws);
    continue when not exists (select 1 from post_targets t
                               where t.post_id = v_post and t.status in ('queued', 'needs_approval'));
    if v_by is distinct from auth.uid() then
      raise exception 'POST_LIMIT: Only the person who made this post, an owner or an admin can change it.'
        using errcode = '42501';
    end if;
    update posts set status = 'approval' where id = v_post and status <> 'approval';
  end loop;
  return null;
end $$;

drop trigger if exists post_media_approval on public.post_media;
create trigger post_media_approval after insert or update or delete on public.post_media
  for each row execute function public.enforce_media_approval();

-- 4. The request: one open request per post, and a teammate cannot write one
-- that is already approved.
create or replace function public.enforce_approval_request()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    if not exists (select 1 from posts p where p.id = new.post_id and p.workspace_id = new.workspace_id) then
      raise exception 'This post is not in this team.' using errcode = '42501';
    end if;
    if public.post_needs_approval(new.workspace_id) then
      new.status := 'pending';
      new.requested_by := auth.uid();
      new.decided_by := null;
      new.decided_at := null;
    end if;
  end if;
  if new.status = 'pending'
     and exists (select 1 from approvals a where a.post_id = new.post_id and a.status = 'pending') then
    return null;
  end if;
  return new;
end $$;

drop trigger if exists approvals_request on public.approvals;
create trigger approvals_request before insert on public.approvals
  for each row execute function public.enforce_approval_request();

revoke all on function public.enforce_post_approval() from public, anon, authenticated;
revoke all on function public.hold_targets_for_approval() from public, anon, authenticated;
revoke all on function public.enforce_target_approval() from public, anon, authenticated;
revoke all on function public.sync_target_approval() from public, anon, authenticated;
revoke all on function public.enforce_media_approval() from public, anon, authenticated;
revoke all on function public.enforce_approval_request() from public, anon, authenticated;
