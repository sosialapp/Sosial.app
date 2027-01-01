-- P369 · The queue serves people first. Every 15 minutes about 300 statistics
-- jobs land at once, and strictly in order they held back replies, posts sent
-- now and WhatsApp files for up to a few minutes. Work someone is waiting for
-- now goes first, then syncing, then statistics; inside each group the order
-- stays the same.
-- Only the order by line differs from the live function.
create or replace function public.claim_job(worker_id text)
returns job_queue
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  rec job_queue%rowtype;
begin
  select * into rec from job_queue
  where (status = 'queued' and run_at <= now())
     or (status = 'running' and locked_at < now() - interval '10 minutes')
  order by case
    when kind = 'snapshot_analytics' then 2
    when kind in (
      'sync_comments', 'sync_inbox', 'sync_mentions', 'sync_channel_posts', 'sync_avatars', 'sync_shop_orders',
      'cleanup_media', 'cleanup_files', 'cleanup_payg_post', 'learn_bank', 'whatsapp_check'
    ) then 1
    else 0 end, run_at, id
  for update skip locked
  limit 1;
  if rec.id is null then
    return null;
  end if;
  update job_queue
  set status = 'running', locked_at = now(), locked_by = worker_id,
      attempts = rec.attempts + 1, updated_at = now()
  where id = rec.id;
  rec.status := 'running';
  rec.attempts := rec.attempts + 1;
  rec.locked_at := now();
  rec.locked_by := worker_id;
  return rec;
end $function$;
