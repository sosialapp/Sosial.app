-- p341: comments follow the channels a teammate was given in Team, the same
-- rule as chats (p339). Mentions are rows in comments, so they follow too.
-- Owners, admins and people with all channels keep everything. Safe to rerun.

drop policy if exists comments_member_read on public.comments;
create policy comments_member_read on public.comments
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

-- The posts the comments sit under.
drop policy if exists comment_posts_member_read on public.comment_posts;
create policy comment_posts_member_read on public.comment_posts
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

-- The first comments table, from before the sync worker. Its channel may be
-- gone; those rows are for owners and admins.
drop policy if exists "workspace members read comments" on public.platform_comments;
create policy "workspace members read comments" on public.platform_comments
  for select to authenticated using (
    channel_id in (select public.my_channel_ids())
    or (channel_id is null and public.workspace_role(workspace_id) in ('owner', 'admin')));
drop policy if exists "workspace members update replies" on public.platform_comments;
create policy "workspace members update replies" on public.platform_comments
  for update to authenticated using (
    channel_id in (select public.my_channel_ids())
    or (channel_id is null and public.workspace_role(workspace_id) in ('owner', 'admin')));

-- The unread badge counts only what the person can open.
create or replace function public.community_unseen(p_workspace uuid)
returns jsonb
language sql security definer set search_path to 'public' as $function$
  with me as (select auth.uid() as uid),
  seen as (
    select comments_seen_at, messages_seen_at
    from public.community_reads
    where workspace_id = p_workspace and user_id = (select uid from me)
  ),
  c as (
    select count(*)::int as n
    from public.comments
    where workspace_id = p_workspace
      and channel_id in (select public.my_channel_ids())
      and status = 'new'
      and is_own = false
      and created_at > coalesce((select comments_seen_at from seen), 'epoch'::timestamptz)
  ),
  m as (
    select count(*)::int as n
    from public.messages msg
    join public.conversations cv on cv.id = msg.conversation_id
    where cv.workspace_id = p_workspace
      and cv.channel_id in (select public.my_channel_ids())
      and msg.direction = 'in'
      and msg.sent_at > coalesce((select messages_seen_at from seen), 'epoch'::timestamptz)
  )
  select case
    when exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = p_workspace
        and wm.user_id = (select uid from me)
        and wm.status = 'active'
    ) then jsonb_build_object('comments', (select n from c), 'messages', (select n from m))
    else jsonb_build_object('comments', 0, 'messages', 0)
  end
$function$;

-- Marking comments as handled or ignored: comments on other channels are skipped.
create or replace function public.comment_set_status(p_comments uuid[], p_status text)
returns integer
language plpgsql security definer set search_path to 'public' as $function$
declare
  n integer;
begin
  if p_status not in ('new', 'resolved', 'ignored') then
    raise exception 'bad_status';
  end if;

  update public.comments c
     set status = p_status
   where c.id = any(p_comments)
     and c.is_own = false
     and c.channel_id in (select public.my_channel_ids());

  get diagnostics n = row_count;
  return n;
end;
$function$;
