-- P306 (self-hosted) · Latest versions of shared functions whose last
-- upstream change shipped together with the hosted paid API product (left out
-- of the open-source release), with that product's parts removed.

create or replace function public.workspace_plan(p_workspace_id uuid)
returns text
language sql
stable security definer
set search_path to 'public'
as $function$
  select public.owner_plan((select owner_id from public.workspaces where id = p_workspace_id));
$function$;

CREATE OR REPLACE FUNCTION public.get_publish_bundle(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  out jsonb;
begin
  select jsonb_build_object(
    'target', jsonb_build_object(
      'id', pt.id, 'provider', pt.provider, 'caption', pt.caption,
      'options', pt.options, 'idempotency_key', pt.idempotency_key,
      'status', pt.status, 'remote_id', pt.remote_id, 'remote_url', pt.remote_url
    ),
    'post', jsonb_build_object(
      'id', p.id, 'title', p.title, 'body', p.body, 'workspace_id', p.workspace_id
    ),
    'media', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'storage_path', ma.storage_path, 'kind', ma.kind,
          'mime_type', ma.mime_type, 'position', pm.position
        )
        order by pm.position
      )
      from post_media pm
      join media_assets ma on ma.id = pm.media_id
      where pm.post_id = p.id
    ), '[]'::jsonb),
    'channel', jsonb_build_object(
      'id', cc.id, 'provider', cc.provider, 'external_id', cc.external_id,
      'instance_url', cc.instance_url, 'metadata', cc.metadata,
      'oauth_app_id', cc.oauth_app_id
    ),
    'secrets', jsonb_build_object(
      'access_secret_id', ct.access_token_secret_id,
      'refresh_secret_id', ct.refresh_token_secret_id,
      'expires_at', ct.expires_at
    )
  )
  into out
  from post_targets pt
  join posts p on p.id = pt.post_id
  join connected_channels cc on cc.id = pt.channel_id
  left join channel_tokens ct on ct.channel_id = cc.id
  where pt.id = target_id;
  return out;
end $function$;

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
end $function$;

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
end $function$;

