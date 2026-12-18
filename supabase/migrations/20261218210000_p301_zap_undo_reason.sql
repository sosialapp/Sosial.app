-- P301 · Zap undo keeps Zap's own reason (docs/zap-plan.md, Phase 4).
--
-- p300's undo wrote "Undone before sending." over zap_actions.reason, which
-- holds Zap's explanation (a handover's "why", a post's "why this"). Undo now
-- leaves it alone; the page already says "Undone".

begin;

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
    -- Published copies are deleted from the networks by the posts delete
    -- trigger (p88), where the network allows it.
    delete from public.posts where id = v_post and workspace_id = a.workspace_id;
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
