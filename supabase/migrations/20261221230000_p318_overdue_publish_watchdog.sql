-- P318: no scheduled post stays "queued" forever.
--
-- Before p267 a rate-limited post lost its job: the job read 'done' while the
-- post stayed 'queued'. Nothing looked for that state, so nobody was told.
-- Every 5 minutes: a target over 15 minutes late with no waiting or running
-- job goes back in the queue (under 6 hours late, at most 3 times) or fails
-- visibly, so the user can retry it.
begin;

create or replace function public.rescue_overdue_targets()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select pt.id, pt.post_id, coalesce(pt.scheduled_at, p.scheduled_at, pt.updated_at) as due,
           j.id as job_id, coalesce(j.requeue_count, 0) as tries
    from post_targets pt
    join posts p on p.id = pt.post_id
    left join job_queue j on j.idempotency_key = 'publish_target:' || pt.id::text
    where pt.status = 'queued'
      and coalesce(pt.remote_id, '') = ''
      and p.status in ('queued', 'publishing', 'partial', 'sent')
      and coalesce(pt.scheduled_at, p.scheduled_at, pt.updated_at) < now() - interval '15 minutes'
      and (j.id is null or j.status not in ('queued', 'running'))
    for update of pt skip locked
  loop
    if r.job_id is not null and r.due > now() - interval '6 hours' and r.tries < 3 then
      update job_queue
      set status = 'queued', attempts = 0, requeue_count = requeue_count + 1,
          run_at = now(), locked_at = null, locked_by = null, updated_at = now()
      where id = r.job_id and status not in ('queued', 'running');
    elsif r.job_id is not null or r.due < now() - interval '6 hours' then
      update post_targets
      set status = 'failed',
          last_error = 'This post missed its time and was not published. Retry it to post now.'
      where id = r.id and status = 'queued';
      perform rollup_post_status(r.post_id);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.rescue_overdue_targets() from public, anon, authenticated;
grant execute on function public.rescue_overdue_targets() to service_role;

-- Old backlog: show as failed without a burst of notifications for posts that
-- are weeks old. Triggers are off for this transaction's update only.
set local session_replication_role = replica;
create temp table p318_old on commit drop as
  select pt.id, pt.post_id from post_targets pt
  join job_queue j on j.idempotency_key = 'publish_target:' || pt.id::text
  where pt.status = 'queued' and coalesce(pt.remote_id, '') = ''
    and j.status = 'done' and pt.scheduled_at < now() - interval '1 day';
update post_targets set status = 'failed', updated_at = now(),
  last_error = 'This post missed its time and was not published. Retry it to post now.'
where id in (select id from p318_old);
select public.rollup_post_status(post_id) from (select distinct post_id from p318_old) x;
set local session_replication_role = origin;

select cron.unschedule(jobid) from cron.job where jobname = 'sosial-rescue-overdue';
select cron.schedule('sosial-rescue-overdue', '*/5 * * * *', 'select public.rescue_overdue_targets()');

commit;
