-- p339: chats follow the channels a teammate was given in Team.
-- Before this, any active member could read and answer every chat in the
-- workspace, whatever Team said. Owners, admins and people with all channels
-- keep everything. Same rule as member_can_use_channel (p337). Safe to rerun.

-- ------------------------------------------------------------------- helpers

-- Every channel this person may use, in all their workspaces.
create or replace function public.member_channel_ids(p_user uuid)
returns setof uuid
language sql stable security definer set search_path = public as $$
  select c.id
    from public.workspace_members m
    join public.connected_channels c on c.workspace_id = m.workspace_id
   where m.user_id = p_user and m.status = 'active'
     and (m.role in ('owner', 'admin') or m.all_channels
          or exists (select 1 from public.member_channel_grants g
                      where g.member_id = m.id and g.provider::text = c.provider::text)
          or exists (select 1 from public.member_account_grants a
                      where a.member_id = m.id and a.channel_id = c.id));
$$;

-- The signed-in person's channels. In policies as "in (select ...)", so it
-- runs once per query and not once per row.
create or replace function public.my_channel_ids()
returns setof uuid
language sql stable security definer set search_path = public as $$
  select public.member_channel_ids(auth.uid());
$$;

-- For server code that skips row level security. Null: no limit. A list: only
-- those channels, and an empty list means none.
create or replace function public.member_channel_limit(p_user uuid, p_workspace uuid)
returns uuid[]
language sql stable security definer set search_path = public as $$
  select case when exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active'
       and m.role not in ('owner', 'admin') and not coalesce(m.all_channels, false))
  then array(select c.id from public.connected_channels c
              where c.workspace_id = p_workspace
                and c.id in (select public.member_channel_ids(p_user)))
  end;
$$;

revoke all on function public.member_channel_ids(uuid) from public, anon, authenticated;
revoke all on function public.member_channel_limit(uuid, uuid) from public, anon, authenticated;
revoke all on function public.my_channel_ids() from public, anon;
grant execute on function public.member_channel_ids(uuid) to service_role;
grant execute on function public.member_channel_limit(uuid, uuid) to service_role;
grant execute on function public.my_channel_ids() to authenticated, service_role;

-- ------------------------------------------------------------------- reading

drop policy if exists conversations_member_read on public.conversations;
create policy conversations_member_read on public.conversations
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists messages_member_read on public.messages;
create policy messages_member_read on public.messages
  for select to authenticated using (
    exists (select 1 from public.conversations c
             where c.id = messages.conversation_id
               and c.channel_id in (select public.my_channel_ids())));

drop policy if exists direct_message_requests_member_read on public.direct_message_requests;
create policy direct_message_requests_member_read on public.direct_message_requests
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

-- Drafts and the reply log quote the message they answer.
drop policy if exists ai_reply_drafts_read on public.ai_reply_drafts;
create policy ai_reply_drafts_read on public.ai_reply_drafts
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

drop policy if exists auto_reply_events_read on public.auto_reply_events;
create policy auto_reply_events_read on public.auto_reply_events
  for select to authenticated using (channel_id in (select public.my_channel_ids()));

-- Zap's replies quote it too. Its post plans and rules stay open to the team.
drop policy if exists zap_actions_read on public.zap_actions;
create policy zap_actions_read on public.zap_actions
  for select to authenticated using (
    public.is_workspace_member(workspace_id)
    and (kind not in ('reply', 'dm', 'handover')
         or channel_id in (select public.my_channel_ids())
         or (channel_id is null and public.zap_can_manage(workspace_id))));

drop policy if exists zap_preview_items_read on public.zap_preview_items;
create policy zap_preview_items_read on public.zap_preview_items
  for select to authenticated using (
    channel_id in (select public.my_channel_ids())
    or (channel_id is null and public.zap_can_manage(workspace_id)));

-- The unread badge counts only chats the person can open.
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

-- ------------------------------------------------------------------- sending

-- Signed-in people only. Server calls have no auth.uid() and are checked in
-- the API code, where the key's creator is known.
create or replace function public.dm_channel_check(p_channel uuid)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.member_can_use_channel(auth.uid(), p_channel) then
    raise exception 'You do not have access to this channel. Ask an owner or admin of your team.'
      using errcode = '42501';
  end if;
end $$;
revoke all on function public.dm_channel_check(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.request_start_conversation(p_channel uuid, p_recipient text, p_text text, p_api_payg boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  ch record;
  v_id uuid;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  if p_recipient is null or length(btrim(p_recipient)) = 0 or length(btrim(p_recipient)) > 200 then
    raise exception 'invalid_recipient';
  end if;
  select id, workspace_id, provider, status into ch from public.connected_channels where id = p_channel;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(ch.workspace_id);
  perform public.dm_channel_check(ch.id);
  if not (ch.provider in ('bluesky', 'mastodon', 'telegram', 'vk')
          or (ch.provider = 'x' and public.x_inbox_enabled_for_workspace(ch.workspace_id))) then
    raise exception 'unsupported';
  end if;
  if ch.status is distinct from 'connected' then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(ch.workspace_id, ch.id, 'social_dm', 'direct messages', 60, 600);

  insert into public.direct_message_requests (workspace_id, channel_id, recipient, body, created_by)
  values (ch.workspace_id, ch.id, btrim(p_recipient), btrim(p_text), auth.uid())
  returning id into v_id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'start_conversation',
    jsonb_build_object(
      'request_id', v_id,
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'start_conversation:' || v_id::text
  );
  return v_id;
end $function$
;

CREATE OR REPLACE FUNCTION public.request_private_reply(p_comment uuid, p_text text, p_api_payg boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c record;
  v_status text;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  select id, workspace_id, channel_id, platform, is_own, private_reply_at
    into c from public.comments where id = p_comment;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(c.workspace_id);
  perform public.dm_channel_check(c.channel_id);
  if c.is_own then raise exception 'own_comment'; end if;
  if not (c.platform in ('facebook', 'instagram', 'bluesky', 'mastodon', 'telegram', 'vk')
          or (c.platform = 'x' and public.x_inbox_enabled_for_workspace(c.workspace_id))) then
    raise exception 'unsupported';
  end if;
  if c.private_reply_at is not null and c.platform in ('facebook', 'instagram') then
    raise exception 'already_sent';
  end if;
  select status into v_status from public.connected_channels where id = c.channel_id;
  if v_status is distinct from 'connected' then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(c.workspace_id, c.channel_id, 'social_dm', 'direct messages', 60, 600);

  update public.comments
     set private_reply_requested_at = now(), private_reply_error = null
   where id = c.id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_private_reply',
    jsonb_build_object(
      'comment_id', c.id,
      'channel_id', c.channel_id,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'send_private_reply:' || gen_random_uuid()::text
  );
end $function$
;
