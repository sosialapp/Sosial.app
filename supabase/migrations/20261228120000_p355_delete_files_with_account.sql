-- p355: files go when their account, workspace or channel goes.
--
-- Deleting a workspace or an account removed the rows, but the uploaded photos
-- and videos stayed in the media store, and profile pictures in Storage. These
-- triggers queue a cleanup_files job in the same transaction as the delete, so
-- every way of deleting is covered. The worker (src/cleanupFiles.ts) removes
-- the files, after checking the owner is really gone.
--
-- Release the worker first: an older one doesn't know this kind of job.
begin;

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars',
  'send_push', 'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment',
  'meta_subscribe', 'moderate_comment', 'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts',
  'delete_channel_post', 'send_private_reply', 'start_conversation', 'sync_mentions', 'zap_daily',
  'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post', 'sync_shop_orders',
  'cleanup_files'])) not valid;

-- tg_argv[0]: 'workspace', 'user' or 'channel'.
create or replace function public.enqueue_file_cleanup()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'cleanup_files',
         jsonb_build_object('owner', tg_argv[0], 'id', old.id),
         now() + p.wait,
         'cleanup_files:' || tg_argv[0] || ':' || old.id::text || ':' || p.n
    -- Again after two hours: an upload link handed out just before the delete
    -- still works for an hour.
    from (values (1, interval '0'), (2, interval '2 hours')) p(n, wait)
   where p.n = 1 or tg_argv[0] = 'workspace'
  on conflict (idempotency_key) do nothing;
  return null;
end $$;

revoke all on function public.enqueue_file_cleanup() from public, anon, authenticated;

drop trigger if exists workspaces_file_cleanup on public.workspaces;
create trigger workspaces_file_cleanup
  after delete on public.workspaces
  for each row execute function public.enqueue_file_cleanup('workspace');

drop trigger if exists profiles_file_cleanup on public.profiles;
create trigger profiles_file_cleanup
  after delete on public.profiles
  for each row execute function public.enqueue_file_cleanup('user');

-- Only Telegram channels have their picture copied into Storage.
drop trigger if exists channels_file_cleanup on public.connected_channels;
create trigger channels_file_cleanup
  after delete on public.connected_channels
  for each row when (old.provider::text = 'telegram')
  execute function public.enqueue_file_cleanup('channel');

commit;
