-- P251 · DM the commenter, start a new DM, and the mentions inbox.
--
-- comments            author_external_id (who wrote it, to DM them later) and
--                     the private-reply state the inbox shows.
-- auto_reply_rules    comment_action: answer comments in public, by DM, or both.
-- direct_message_requests
--                     one row per "new message" a person or an agent starts;
--                     the worker sends it and records sent / failed here.
-- request_private_reply / request_start_conversation
--                     the only way in: member + paid plan + supported network,
--                     for signed-in users and the service role (API/MCP).
-- Job kinds send_private_reply and start_conversation were added in p248.

alter table public.comments
  add column if not exists author_external_id text,
  add column if not exists private_reply_requested_at timestamptz,
  add column if not exists private_reply_at timestamptz,
  add column if not exists private_reply_error text;

alter table public.auto_reply_rules
  add column if not exists comment_action text not null default 'reply';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_comment_action_check') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_comment_action_check check (comment_action in ('reply', 'dm', 'both'));
  end if;
end $$;

create table if not exists public.direct_message_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  recipient text not null check (length(recipient) between 1 and 200),
  body text not null check (length(body) between 1 and 2000),
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  error text,
  conversation_id uuid references public.conversations(id) on delete set null,
  created_by uuid,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists direct_message_requests_ws_idx
  on public.direct_message_requests (workspace_id, created_at desc);

alter table public.direct_message_requests enable row level security;
drop policy if exists direct_message_requests_member_read on public.direct_message_requests;
create policy direct_message_requests_member_read on public.direct_message_requests for select
  using (exists (
    select 1 from public.workspace_members m
    where m.workspace_id = direct_message_requests.workspace_id
      and m.user_id = auth.uid() and m.status = 'active'
  ));
revoke insert, update, delete on public.direct_message_requests from anon, authenticated;
grant select on public.direct_message_requests to authenticated;
grant all on public.direct_message_requests to service_role;

-- Who may send for this workspace: an active member, or the service role
-- (the API and MCP check the key first). Raises plain codes the apps map.
create or replace function public.dm_sender_check(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_plan text;
begin
  if auth.uid() is not null and not exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_workspace and m.user_id = auth.uid() and m.status = 'active'
  ) then
    raise exception 'not_member';
  end if;
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not_member';
  end if;
  v_plan := coalesce(public.workspace_plan(p_workspace), 'free');
  if v_plan = 'free' then
    raise exception 'paid_only';
  end if;
end;
$$;
revoke all on function public.dm_sender_check(uuid) from public, anon, authenticated;
grant execute on function public.dm_sender_check(uuid) to service_role;

create or replace function public.request_private_reply(p_comment uuid, p_text text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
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
  if c.is_own then raise exception 'own_comment'; end if;
  if not (c.platform in ('facebook', 'instagram', 'bluesky', 'mastodon', 'telegram', 'vk')
          or (c.platform = 'x' and public.x_inbox_enabled())) then
    raise exception 'unsupported';
  end if;
  if c.private_reply_at is not null and c.platform in ('facebook', 'instagram') then
    raise exception 'already_sent';
  end if;
  select status into v_status from public.connected_channels where id = c.channel_id;
  if v_status is distinct from 'connected' then raise exception 'channel_not_connected'; end if;

  update public.comments
     set private_reply_requested_at = now(), private_reply_error = null
   where id = c.id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_private_reply',
    jsonb_build_object('comment_id', c.id, 'channel_id', c.channel_id, 'text', btrim(p_text)),
    now(),
    'send_private_reply:' || gen_random_uuid()::text
  );
end;
$$;
revoke all on function public.request_private_reply(uuid, text) from public, anon;
grant execute on function public.request_private_reply(uuid, text) to authenticated, service_role;

create or replace function public.request_start_conversation(p_channel uuid, p_recipient text, p_text text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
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
  if not (ch.provider in ('bluesky', 'mastodon', 'telegram', 'vk')
          or (ch.provider = 'x' and public.x_inbox_enabled())) then
    raise exception 'unsupported';
  end if;
  if ch.status is distinct from 'connected' then raise exception 'channel_not_connected'; end if;

  insert into public.direct_message_requests (workspace_id, channel_id, recipient, body, created_by)
  values (ch.workspace_id, ch.id, btrim(p_recipient), btrim(p_text), auth.uid())
  returning id into v_id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('start_conversation', jsonb_build_object('request_id', v_id), now(), 'start_conversation:' || v_id::text);
  return v_id;
end;
$$;
revoke all on function public.request_start_conversation(uuid, text, text) from public, anon;
grant execute on function public.request_start_conversation(uuid, text, text) to authenticated, service_role;

-- Auto-replies: comment rules may now send a private reply instead.
create or replace function public.enqueue_auto_reply_send(
  p_event uuid,
  p_kind text,
  p_payload jsonb,
  p_run_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_job bigint;
begin
  if p_kind not in ('reply_comment', 'send_message', 'send_private_reply') then
    raise exception 'bad_auto_reply_kind';
  end if;
  if not exists (
    select 1 from public.auto_reply_events
     where id = p_event and status = 'queued'
  ) then
    raise exception 'auto_reply_event_not_queued';
  end if;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    p_kind,
    p_payload || jsonb_build_object('auto_event_id', p_event),
    coalesce(p_run_at, now()),
    'auto_send:' || p_event::text
  )
  on conflict (idempotency_key) do update set updated_at = now()
  returning id into v_job;

  update public.auto_reply_events
     set job_id = v_job
   where id = p_event;

  return v_job;
end;
$$;

-- The DM half of a "both" rule. It carries auto_dm_event_id, not
-- auto_event_id, so the event's sent/failed status follows the public reply.
create or replace function public.enqueue_auto_reply_dm(
  p_event uuid,
  p_payload jsonb,
  p_run_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_job bigint;
begin
  if not exists (select 1 from public.auto_reply_events where id = p_event and status = 'queued') then
    raise exception 'auto_reply_event_not_queued';
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_private_reply',
    p_payload || jsonb_build_object('auto_dm_event_id', p_event),
    coalesce(p_run_at, now()),
    'auto_dm:' || p_event::text
  )
  on conflict (idempotency_key) do update set updated_at = now()
  returning id into v_job;
  return v_job;
end;
$$;
revoke all on function public.enqueue_auto_reply_dm(uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.enqueue_auto_reply_dm(uuid, jsonb, timestamptz) to service_role;

-- Mentions inbox: posts elsewhere that mention or tag the account, filed as
-- comments with kind 'mention' (their thread is the mentioning post). Every
-- existing row is a comment.
alter table public.comments
  add column if not exists kind text not null default 'comment';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'comments_kind_check') then
    alter table public.comments add constraint comments_kind_check check (kind in ('comment', 'mention'));
  end if;
end $$;
create index if not exists comments_mentions_idx
  on public.comments (workspace_id, created_at desc)
  where kind = 'mention';
