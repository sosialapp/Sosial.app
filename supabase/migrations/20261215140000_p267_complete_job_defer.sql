-- P267 — A deferred job stays queued.
--
-- Worker handlers (publish_target daily window, auto-reply DM waiting for the
-- public reply) call defer_job() to put a claimed job back to 'queued' at a
-- later run_at and return. The worker then calls complete_job(id, true), whose
-- unguarded UPDATE was flipping that queued job straight to 'done', losing the
-- deferred work. Only complete a job that is still in 'running'.

begin;

create or replace function public.complete_job(job_id bigint, ok boolean, err text default null)
returns void
language plpgsql security definer set search_path = public as $function$
declare
  a integer;
  m integer;
  k text;
  pt uuid;
  pid uuid;
  rid text;
  rurl text;
begin
  select attempts, max_attempts, kind,
         nullif(payload->>'post_target_id', '')::uuid
    into a, m, k, pt
  from job_queue
  where id = job_id;
  if not found then
    return;
  end if;

  if ok then
    update job_queue
    set status = 'done', last_error = null,
        locked_at = null, locked_by = null, updated_at = now()
    where id = job_id and status = 'running';
    return;
  end if;

  if a >= m then
    update job_queue
    set status = 'dead', last_error = err,
        locked_at = null, locked_by = null, updated_at = now()
    where id = job_id and status = 'running';

    if k = 'publish_target' and pt is not null then
      select remote_id, remote_url into rid, rurl
      from post_targets
      where id = pt and status in ('queued', 'publishing');
      if found then
        if coalesce(rid, '') <> '' then
          -- It did publish; record success rather than failing a live post.
          perform mark_target_sent(pt, rid, coalesce(rurl, ''));
        else
          update post_targets
          set status = 'failed',
              last_error = coalesce(err, 'publish job ran out of attempts'),
              updated_at = now()
          where id = pt and status in ('queued', 'publishing');
          select post_id into pid from post_targets where id = pt;
          if pid is not null then
            perform rollup_post_status(pid);
          end if;
        end if;
      end if;
    end if;
    return;
  end if;

  update job_queue
  set status = 'queued', last_error = err,
      locked_at = null, locked_by = null,
      run_at = now() + (power(2, least(a, 3))::text || ' minutes')::interval,
      updated_at = now()
  where id = job_id and status = 'running';
end $function$;

commit;

notify pgrst, 'reload schema';
