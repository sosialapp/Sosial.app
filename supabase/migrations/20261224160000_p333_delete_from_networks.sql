-- P333 · "Delete from the networks too" really deletes there.
--
-- Since p88 a posts delete queued delete_post_target jobs that held only the
-- target's id. The delete also cascades to post_targets, so by the time the
-- worker ran the row was gone: it found nothing, did nothing and reported
-- done, and the post stayed live. The job now carries what the worker needs.
--
-- It is also opt-in now. Phone cleanup, post edits, the public API and old app
-- versions all use a plain delete without asking about the networks, so:
--   delete from posts                  -> Sosial only, never the networks
--   delete_post_everywhere(post)       -> Sosial and the networks
--   zap__undo of a published post      -> Sosial and the networks (it asks)
-- delete_post_keep_remote (p260) stays for the apps that call it.

begin;

create or replace function public.enqueue_remote_deletes_on_post_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('sosial.delete_remote', true), '') <> 'on' then
    return old;
  end if;
  -- Before the cascade, while the targets still exist. Same transaction: if
  -- the delete fails, these jobs go with it.
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'delete_post_target',
         jsonb_build_object(
           'post_target_id', t.id,
           'channel_id', t.channel_id,
           'provider', t.provider,
           'remote_id', t.remote_id,
           'channel_post_id', (select cp.id from public.channel_posts cp where cp.post_target_id = t.id limit 1)
         ),
         now(),
         'delete_post_target:' || t.id::text
  from public.post_targets t
  where t.post_id = old.id
    and t.channel_id is not null
    and coalesce(t.remote_id, '') <> ''
  on conflict (idempotency_key) do nothing;
  return old;
end;
$$;

-- The snapshot table and its second trigger have no job left.
drop trigger if exists trg_posts_remote_del_enqueue on public.posts;
drop function if exists public.enqueue_remote_deletes_after();

-- Runs as the caller: RLS decides who may delete, same as a plain delete.
create or replace function public.delete_post_everywhere(p_post uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  n integer;
begin
  perform set_config('sosial.delete_remote', 'on', true);
  delete from public.posts where id = p_post;
  get diagnostics n = row_count;
  perform set_config('sosial.delete_remote', '', true);
  if n = 0 then
    raise exception 'Delete was blocked (permissions). Reload the page and try again.';
  end if;
  return n;
end;
$$;

revoke all on function public.delete_post_everywhere(uuid) from public, anon;
grant execute on function public.delete_post_everywhere(uuid) to authenticated;

-- p301's undo, with the published copies removed on purpose.
create or replace function public.zap__undo(p_action uuid, p_actor uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.zap_actions%rowtype;
  v_job bigint;
  v_post uuid;
  v_published boolean;
  v_rule uuid;
begin
  select * into a from public.zap_actions where id = p_action for update;
  if not found then raise exception 'zap: This was removed. Refresh the page.'; end if;

  if a.kind in ('reply', 'dm', 'handover') then
    if a.status <> 'approved' then raise exception 'zap: Only a reply that is still waiting to send can be undone.'; end if;
    -- The action first: the job's status trigger then finds nothing to update.
    update public.zap_actions
       set status = 'proposed', auto = false, decided_by = null, decided_at = null,
           result = coalesce(result, '{}'::jsonb) - 'job_id',
           payload = payload - 'sent_text' - 'edited' - 'send_at'
     where id = a.id;
    delete from public.job_queue
     where id = nullif(a.result ->> 'job_id', '')::bigint and status = 'queued'
     returning id into v_job;
    if v_job is null then raise exception 'zap: It is already on its way and can''t be undone.'; end if;
    return jsonb_build_object('ok', true, 'status', 'proposed');

  elsif a.kind = 'post' then
    if a.status <> 'done' then raise exception 'zap: Only a scheduled or published post can be undone.'; end if;
    v_post := nullif(a.result ->> 'post_id', '')::uuid;
    if exists (select 1 from public.post_targets where post_id = v_post and status not in ('queued', 'pending', 'sent', 'failed', 'skipped', 'needs_approval')) then
      raise exception 'zap: It is publishing right now. Try again in a minute.';
    end if;
    v_published := exists (select 1 from public.post_targets where post_id = v_post and status = 'sent');
    -- Keep the photo: deleting a post cleans up media no other post uses,
    -- and Zap's photos belong to the content bank.
    delete from public.post_media where post_id = v_post;
    -- Published copies go from the networks too, where the network allows it:
    -- the page asks for exactly that before it calls undo (p333).
    perform set_config('sosial.delete_remote', 'on', true);
    delete from public.posts where id = v_post and workspace_id = a.workspace_id;
    perform set_config('sosial.delete_remote', '', true);
    if v_published or (a.plan_day is not null and a.plan_day < (now() at time zone public.zap_timezone(a.workspace_id))::date) then
      update public.zap_actions set status = 'undone', undone_at = now(), decided_by = p_actor where id = a.id;
      return jsonb_build_object('ok', true, 'status', 'undone', 'published', v_published);
    end if;
    update public.zap_actions
       set status = 'proposed', auto = false, decided_by = null, decided_at = null, done_at = null,
           result = coalesce(result, '{}'::jsonb) - 'post_id'
     where id = a.id;
    return jsonb_build_object('ok', true, 'status', 'proposed', 'published', false);

  elsif a.kind = 'rule' then
    if a.status <> 'done' then raise exception 'zap: Only a saved rule can be undone.'; end if;
    v_rule := nullif(a.result ->> 'rule_id', '')::uuid;
    delete from public.auto_reply_rules where id = v_rule and workspace_id = a.workspace_id;
    update public.zap_actions set status = 'undone', undone_at = now(), decided_by = p_actor where id = a.id;
    return jsonb_build_object('ok', true, 'status', 'undone');
  end if;
  raise exception 'zap: This can''t be undone.';
end;
$$;

revoke all on function public.zap__undo(uuid, uuid) from public, anon, authenticated;

commit;
notify pgrst, 'reload schema';
