-- P379 · WhatsApp: answer one message (a quote). The answered message's
-- WhatsApp id travels in the send_message job as reply_to and is kept in
-- extra.reply_to, where p370 already keeps it for what customers quote.

create or replace function public.whatsapp_queue_reply(p_conversation uuid, p_reply text, p_text text, p_file jsonb default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null
     or (p_file is null and btrim(coalesce(p_text, '')) = '')
     or (p_file is not null and coalesce(p_file ->> 'path', '') = '')
     or length(btrim(coalesce(p_text, ''))) > (case when p_file is null then 4096 else 1024 end) then
    raise exception 'invalid_message';
  end if;
  -- After 30 days WhatsApp would send it without the quote.
  if not exists (select 1 from public.messages
                  where conversation_id = v_conv.id and external_id = p_reply and status = 'sent'
                    and sent_at > now() - interval '30 days' and not coalesce((extra ->> 'deleted')::boolean, false)) then
    raise exception 'invalid_reply';
  end if;
  perform public.social_action_check(v_conv.workspace_id, v_conv.channel_id, 'social_dm', 'direct messages', 600, 5000);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_message', jsonb_strip_nulls(jsonb_build_object('channel_id', v_conv.channel_id, 'conversation_id', v_conv.id,
          'text', btrim(coalesce(p_text, '')), 'reply_to', p_reply, 'file', p_file)), now(), 'send_message:' || gen_random_uuid()::text);
end $$;

-- As in p371, plus the answered message. The old worker calls it without p_reply.
drop function if exists public.whatsapp_send_start(uuid, bigint, text, jsonb);
create or replace function public.whatsapp_send_start(p_conversation uuid, p_job bigint, p_text text, p_file jsonb default null, p_reply text default null)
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
  values (v_conv.id, 'out', p_text, case when p_file is null then '[]' else jsonb_build_array(p_file) end, now(), case when v_no is null then 'pending' else 'failed' end, v_no,
          jsonb_strip_nulls(jsonb_build_object('job', p_job, 'reply_to', nullif(p_reply, ''))))
  returning id into v_id;
  if v_no is not null then return jsonb_build_object('message', v_id, 'refused', true); end if;
  return jsonb_build_object(
    'message', v_id,
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1));
end $$;

revoke execute on function public.whatsapp_queue_reply(uuid, text, text, jsonb), public.whatsapp_send_start(uuid, bigint, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.whatsapp_queue_reply(uuid, text, text, jsonb), public.whatsapp_send_start(uuid, bigint, text, jsonb, text)
  to service_role;

notify pgrst, 'reload schema';
