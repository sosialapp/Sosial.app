-- P291 - Allow X comment and DM inbox features for API PAYG workspaces.
-- The main hosted product keeps X to publishing and analytics unless the
-- global X_INBOX switch is on. PAYG workspaces always get X inbox features.
begin;

create or replace function public.x_inbox_enabled_for_workspace(p_workspace uuid)
returns boolean
language sql
security definer
stable
set search_path = public, private
as $$
  select public.x_inbox_enabled()
      or exists (
        select 1 from public.workspaces w
         where w.id = p_workspace and w.is_payg = true
      );
$$;
revoke all on function public.x_inbox_enabled_for_workspace(uuid) from public, anon;
grant execute on function public.x_inbox_enabled_for_workspace(uuid) to authenticated, service_role;

create or replace function public.enqueue_unified_sync()
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
  cyc bigint := floor(extract(epoch from now()) / 300)::bigint;
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id),
         now() + make_interval(secs => public.sync_slot(c.id)),
         k.kind::text || ':' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky','telegram','vk'))
      or (c.provider = 'x' and (x_on or coalesce(w.is_payg, false)))
    )
    and (
      case
        when c.provider = 'telegram'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        when c.provider in ('facebook','instagram','vk') and c.last_webhook_at > now() - interval '24 hours'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        when w.inbox_active_at > now() - interval '2 hours'
          or exists (
            select 1 from public.auto_reply_rules r
            left join public.auto_reply_settings s on s.workspace_id = r.workspace_id
            where r.workspace_id = c.workspace_id and r.enabled and coalesce(s.paused, false) = false
          )
          or exists (
            select 1 from public.ai_reply_settings a
            where a.workspace_id = c.workspace_id and a.enabled and a.mode = 'auto'
          )
          then true
        else (cyc + public.sync_slot(c.id)) % 3 = 0
      end
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;

create or replace function public.enqueue_unified_sync_on_demand(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
begin
  update public.workspaces
     set inbox_active_at = now()
   where id = p_workspace
     and (inbox_active_at is null or inbox_active_at < now() - interval '1 minute');

  update public.job_queue j
     set run_at = now(),
         payload = j.payload || jsonb_build_object('on_demand', true, 'workspace_id', p_workspace)
    from public.connected_channels c
   where c.workspace_id = p_workspace
     and j.payload->>'channel_id' = c.id::text
     and j.kind in ('sync_inbox', 'sync_comments')
     and j.status = 'queued'
     and j.run_at > now();

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id, 'on_demand', true, 'workspace_id', p_workspace),
         now(),
         k.kind::text || ':od:' || c.id::text || ':' || to_char(clock_timestamp(), 'YYYY-MM-DD-HH24-MI-SS')
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.workspace_id = p_workspace
    and c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky','telegram','vk'))
      or (c.provider = 'x' and (x_on or coalesce(w.is_payg, false)))
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '10 minutes')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;

revoke all on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
from public, anon, authenticated;
grant execute on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
to service_role;

create or replace function public.request_private_reply(
  p_comment uuid,
  p_text text,
  p_api_payg boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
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
end $$;
revoke all on function public.request_private_reply(uuid, text, boolean) from public, anon;
grant execute on function public.request_private_reply(uuid, text, boolean) to authenticated, service_role;

create or replace function public.request_start_conversation(
  p_channel uuid,
  p_recipient text,
  p_text text,
  p_api_payg boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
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
end $$;
revoke all on function public.request_start_conversation(uuid, text, text, boolean) from public, anon;
grant execute on function public.request_start_conversation(uuid, text, text, boolean) to authenticated, service_role;

commit;
notify pgrst, 'reload schema';
