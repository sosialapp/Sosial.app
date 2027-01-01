-- P371 · WhatsApp: send a file or a reaction from Sosial. The file is already
-- uploaded into chat-files when the job is queued; inbox-send checked its path,
-- type and size. Both use the send_message job, so they go before syncing.

create or replace function public.whatsapp_queue_file(p_conversation uuid, p_text text, p_file jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null or coalesce(p_file ->> 'path', '') = '' or length(coalesce(p_text, '')) > 1024 then
    raise exception 'invalid_message';
  end if;
  perform public.social_action_check(v_conv.workspace_id, v_conv.channel_id, 'social_dm', 'direct messages', 600, 5000);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_message', jsonb_build_object('channel_id', v_conv.channel_id, 'conversation_id', v_conv.id,
          'text', btrim(coalesce(p_text, '')), 'file', p_file), now(), 'send_message:' || gen_random_uuid()::text);
end $$;

/** An empty p_emoji takes the reaction back. Meta only lets a business react to
    what the customer wrote, up to 30 days back. */
create or replace function public.whatsapp_queue_reaction(p_conversation uuid, p_message uuid, p_emoji text)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations; v_msg public.messages;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  select * into v_msg from public.messages where id = p_message and conversation_id = v_conv.id;
  if v_msg.id is null or v_msg.direction <> 'in' or v_msg.external_id is null or coalesce((v_msg.extra ->> 'deleted')::boolean, false)
     or v_msg.sent_at < now() - interval '30 days' then
    raise exception 'invalid_reaction';
  end if;
  perform public.social_action_check(v_conv.workspace_id, v_conv.channel_id, 'social_dm', 'direct messages', 600, 5000);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_message', jsonb_build_object('channel_id', v_conv.channel_id, 'conversation_id', v_conv.id,
          'reaction', jsonb_build_object('message', v_msg.id, 'emoji', coalesce(p_emoji, ''))), now(), 'send_message:' || gen_random_uuid()::text);
end $$;

-- What the worker needs for a reaction; null when there is nothing to react to any more.
create or replace function public.whatsapp_react_start(p_message uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('target', m.external_id,
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = m.conversation_id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = m.conversation_id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1))
    from public.messages m
   where m.id = p_message and m.external_id is not null and not coalesce((m.extra ->> 'deleted')::boolean, false);
$$;

create or replace function public.whatsapp_react_result(p_message uuid, p_emoji text, p_error text)
returns void language sql security definer set search_path = public as $$
  update public.messages
     set extra = case
           when p_error is not null then coalesce(extra, '{}') || jsonb_build_object('reaction_error', p_error)
           when coalesce(p_emoji, '') = '' then coalesce(extra, '{}') - 'reaction_out' - 'reaction_error'
           else (coalesce(extra, '{}') - 'reaction_error') || jsonb_build_object('reaction_out', p_emoji) end
   where id = p_message;
$$;

-- As in p364, plus the file. A new argument makes a new function, so the old one goes.
drop function if exists public.whatsapp_send_start(uuid, bigint, text);
create or replace function public.whatsapp_send_start(p_conversation uuid, p_job bigint, p_text text, p_file jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversations;
  v_ch public.connected_channels;
  v_id uuid;
  v_no text;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null then return jsonb_build_object('again', true); end if;
  select * into v_ch from public.connected_channels where id = v_conv.channel_id;
  perform pg_advisory_xact_lock(hashtextextended('whatsapp:' || v_ch.id::text, 0));
  if exists (select 1 from public.messages where conversation_id = v_conv.id
                and sent_at > now() - interval '3 days' and extra ->> 'job' = p_job::text) then
    return jsonb_build_object('again', true);
  end if;
  v_no := case
    when v_ch.status <> 'connected' then 'This number is not connected. Connect it again on the WhatsApp page.'
    when coalesce(v_conv.last_in_at, '-infinity') <= now() - interval '24 hours'
      then 'WhatsApp only lets you reply within 24 hours of their last message. You can reply again when they write.'
  end;
  insert into public.messages (conversation_id, direction, body, attachments, sent_at, status, error, extra)
  values (v_conv.id, 'out', p_text, case when p_file is null then '[]' else jsonb_build_array(p_file) end, now(), case when v_no is null then 'pending' else 'failed' end, v_no, jsonb_build_object('job', p_job))
  returning id into v_id;
  if v_no is not null then return jsonb_build_object('message', v_id, 'refused', true); end if;
  return jsonb_build_object(
    'message', v_id,
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1));
end $$;

revoke execute on function
  public.whatsapp_queue_file(uuid, text, jsonb), public.whatsapp_queue_reaction(uuid, uuid, text), public.whatsapp_react_start(uuid),
  public.whatsapp_react_result(uuid, text, text), public.whatsapp_send_start(uuid, bigint, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_queue_file(uuid, text, jsonb), public.whatsapp_queue_reaction(uuid, uuid, text), public.whatsapp_react_start(uuid),
  public.whatsapp_react_result(uuid, text, text), public.whatsapp_send_start(uuid, bigint, text, jsonb)
  to service_role;

notify pgrst, 'reload schema';
