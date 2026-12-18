-- p248: Posts view. The latest 50 posts of every channel, made in Sosial or
-- not, and "delete on the network" for any of them.
--
-- channel_posts (p120) already holds the latest posts per channel. This adds:
--   deleted_at / delete_requested_at / delete_error / delete_outcome
--       the delete lifecycle shown in the view (worker: remoteDelete.ts)
--   channel_post_syncs
--       when the list was last read and why a read failed, so a refused
--       read shows its reason instead of an empty list
--   request_channel_posts_sync(channel) / request_channel_post_delete(post)
--       what web and mobile call; both check the caller's workspace role
--
-- The job kind list is widened once here for the later phases too
-- (send_private_reply, start_conversation, sync_mentions), so parallel work
-- never has two migrations redefining the same constraint.

-- ------------------------------------------------------------ queue kind ---
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (
  kind in (
    'publish_target','refresh_token','snapshot_analytics','cleanup_media',
    'send_invite','sync_avatars','send_push','delete_post_target',
    'sync_inbox','sync_comments','send_message','reply_comment',
    'meta_subscribe','moderate_comment','auto_reply','push_user',
    'learn_bank',
    'sync_channel_posts','delete_channel_post',
    'send_private_reply','start_conversation','sync_mentions'
  )
);

-- --------------------------------------------------------- channel_posts ---
alter table public.channel_posts add column if not exists deleted_at timestamptz;
alter table public.channel_posts add column if not exists delete_requested_at timestamptz;
alter table public.channel_posts add column if not exists delete_error text;
alter table public.channel_posts add column if not exists delete_outcome text;

create index if not exists channel_posts_channel_posted_idx
  on public.channel_posts (channel_id, posted_at desc)
  where deleted_at is null;

-- ---------------------------------------------------- channel_post_syncs ---
create table if not exists public.channel_post_syncs (
  channel_id uuid primary key references public.connected_channels (id) on delete cascade,
  synced_at timestamptz not null default now(),
  saved integer not null default 0,
  -- Plain-language reason the last read failed; null when it worked.
  error text
);

alter table public.channel_post_syncs enable row level security;

drop policy if exists channel_post_syncs_member_read on public.channel_post_syncs;
create policy channel_post_syncs_member_read on public.channel_post_syncs
  for select to authenticated
  using (exists (
    select 1 from public.connected_channels c
    where c.id = channel_post_syncs.channel_id and public.is_workspace_member(c.workspace_id)
  ));

grant select on public.channel_post_syncs to authenticated;
grant all on public.channel_post_syncs to service_role;

-- ------------------------------------------------------------------ RPCs ---
-- Refresh the list now. Any active member may; at most one queued refresh
-- per channel per minute.
create or replace function public.request_channel_posts_sync(p_channel uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then raise exception 'not_found'; end if;
  if not public.is_workspace_member(v_ws) then raise exception 'forbidden'; end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'sync_channel_posts',
    jsonb_build_object('channel_id', p_channel),
    now(),
    'sync_channel_posts:' || p_channel::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  )
  on conflict (idempotency_key) do nothing;
end;
$$;

-- Delete one listed post on its network. Owners and admins only: this can't
-- be undone on most networks. A retry after an error queues a fresh job.
create or replace function public.request_channel_post_delete(p_post uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
  v_deleted timestamptz;
begin
  select workspace_id, deleted_at into v_ws, v_deleted from public.channel_posts where id = p_post;
  if v_ws is null then raise exception 'not_found'; end if;
  if coalesce(public.workspace_role(v_ws)::text, '') not in ('owner', 'admin') then
    raise exception 'forbidden';
  end if;
  if v_deleted is not null then return; end if;
  update public.channel_posts
     set delete_requested_at = now(), delete_error = null
   where id = p_post;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'delete_channel_post',
    jsonb_build_object('channel_post_id', p_post),
    now(),
    'delete_channel_post:' || p_post::text || ':' || extract(epoch from now())::bigint::text
  )
  on conflict (idempotency_key) do nothing;
end;
$$;

revoke all on function public.request_channel_posts_sync(uuid) from public, anon;
revoke all on function public.request_channel_post_delete(uuid) from public, anon;
grant execute on function public.request_channel_posts_sync(uuid) to authenticated, service_role;
grant execute on function public.request_channel_post_delete(uuid) to authenticated, service_role;
