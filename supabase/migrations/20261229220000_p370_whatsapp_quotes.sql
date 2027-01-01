-- P370 · WhatsApp quotes: a message that answers another one keeps that message's
-- WhatsApp id in extra.reply_to, so the chat can show what it answers. Only the
-- insert differs from p364 in both functions.
create or replace function public.whatsapp_ingest(p_phone text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  ch public.connected_channels;
  r jsonb;
  v_ids text[];
  v_conv uuid;
  v_msg public.messages;
  v_new uuid;
  v_at timestamptz;
  v_n integer := 0;
  v_key text;
  v_rank integer;
begin
  for ch in select * from public.connected_channels
             where provider::text = 'whatsapp' and external_id = p_phone and status in ('connected', 'inactive')
  loop
    v_n := v_n + 1;
    -- One update at a time per number: two at once could open one chat twice.
    perform pg_advisory_xact_lock(hashtextextended('whatsapp:' || ch.id::text, 0));
    for r in select * from jsonb_array_elements(p_rows) loop
      v_ids := array(select jsonb_array_elements_text(coalesce(r -> 'ids', '[]')));
      v_at := coalesce(to_timestamp((r ->> 'at')::double precision), now());

      if r ->> 'kind' = 'message' then
        v_conv := public.whatsapp_conversation(ch.id, v_ids, r ->> 'phone', r ->> 'user', r ->> 'name', true);
        continue when v_conv is null or coalesce(r ->> 'id', '') = '';
        v_new := null;
        insert into public.messages (conversation_id, external_id, direction, body, attachments, sent_at, status, source, delivery, extra)
        values (v_conv, r ->> 'id', r ->> 'dir', coalesce(r ->> 'body', ''), coalesce(r -> 'attachments', '[]'), v_at, 'sent',
                nullif(r ->> 'source', ''), case when r ->> 'dir' = 'out' then 'sent' end,
                case when coalesce(r ->> 'reply_to', '') <> '' then jsonb_build_object('reply_to', r ->> 'reply_to') end)
        on conflict (conversation_id, external_id) do nothing
        returning id into v_new;
        continue when v_new is null;
        update public.conversations
           set last_message_at = greatest(last_message_at, v_at),
               unread_count = case when r ->> 'dir' = 'out' then 0 else least(unread_count + 1, 200) end
         where id = v_conv;
        if jsonb_path_exists(coalesce(r -> 'attachments', '[]'), '$[*].media_id') then
          perform public.whatsapp_media_job(ch.id, v_new);
        end if;
        if r ->> 'dir' = 'in' and not (ch.metadata ? 'waFirstAt') then
          ch.metadata := ch.metadata || jsonb_build_object('waFirstAt', v_at);
          update public.connected_channels set metadata = metadata || jsonb_build_object('waFirstAt', v_at) where id = ch.id;
        end if;

      elsif r ->> 'kind' in ('edit', 'revoke', 'reaction') then
        v_conv := public.whatsapp_conversation(ch.id, v_ids, r ->> 'phone', r ->> 'user', null, false);
        continue when v_conv is null;
        select * into v_msg from public.messages where conversation_id = v_conv and external_id = r ->> 'target' for update;
        continue when v_msg.id is null;
        if r ->> 'kind' = 'reaction' then
          v_key := 'reaction_' || (r ->> 'dir');
          update public.messages
             set extra = case when coalesce(r ->> 'emoji', '') = '' then coalesce(extra, '{}') - v_key
                              else coalesce(extra, '{}') || jsonb_build_object(v_key, r ->> 'emoji') end
           where id = v_msg.id;
        elsif r ->> 'kind' = 'revoke' then
          perform public.whatsapp_drop_files(ch.id, v_msg.attachments);
          update public.messages set body = '', attachments = '[]', extra = coalesce(extra, '{}') || '{"deleted":true}' where id = v_msg.id;
        else
          update public.messages
             set body = coalesce(r ->> 'body', ''), extra = coalesce(extra, '{}') || '{"edited":true}'
           where id = v_msg.id and not coalesce((extra ->> 'deleted')::boolean, false);
        end if;

      elsif r ->> 'kind' = 'status' then
        v_msg := null;
        if coalesce(r ->> 'ref', '') ~ '^[0-9a-f-]{36}$' then
          select m.* into v_msg from public.messages m join public.conversations c on c.id = m.conversation_id
           where m.id = (r ->> 'ref')::uuid and c.channel_id = ch.id for update of m;
        end if;
        if v_msg.id is null then
          v_conv := public.whatsapp_conversation(ch.id, array[r ->> 'to'], null, null, null, false);
          select * into v_msg from public.messages where conversation_id = v_conv and external_id = r ->> 'id' for update;
        end if;
        if v_msg.id is not null then
          if r ->> 'status' = 'failed' then
            -- Late news about a message that did arrive changes nothing.
            if coalesce(v_msg.delivery, 'sent') = 'sent' then
              update public.messages set status = 'failed', delivery = null, error = nullif(r ->> 'error', ''),
                     external_id = coalesce(external_id, r ->> 'id') where id = v_msg.id;
              perform public.refresh_conversation_reply_state(array[v_msg.conversation_id]);
            end if;
          else
            v_rank := array_position(array['sent', 'delivered', 'read'], r ->> 'status');
            if v_rank > coalesce(array_position(array['sent', 'delivered', 'read'], v_msg.delivery), 0) then
              update public.messages set status = 'sent', error = null, delivery = r ->> 'status',
                     external_id = coalesce(external_id, r ->> 'id') where id = v_msg.id;
              if v_msg.status <> 'sent' then
                update public.conversations set last_message_at = greatest(last_message_at, v_msg.sent_at) where id = v_msg.conversation_id;
                perform public.refresh_conversation_reply_state(array[v_msg.conversation_id]);
              end if;
            end if;
          end if;
        end if;
        if r ->> 'status' in ('delivered', 'read') and jsonb_typeof(r -> 'pricing') = 'object' then
          perform public.whatsapp_count_message(ch, r ->> 'id', coalesce(r ->> 'to', ''), r -> 'pricing', v_at);
        end if;

      elsif r ->> 'kind' = 'contact' then
        if coalesce((r ->> 'remove')::boolean, false) then
          delete from public.whatsapp_ids where channel_id = ch.id and wa_id = any(v_ids) and conversation_id is null;
          update public.whatsapp_ids set contact_name = null where channel_id = ch.id and wa_id = any(v_ids);
        elsif coalesce(btrim(r ->> 'name'), '') <> '' then
          insert into public.whatsapp_ids (channel_id, wa_id, contact_name)
          select ch.id, i, btrim(r ->> 'name') from unnest(v_ids) i where i <> ''
          on conflict (channel_id, wa_id) do update set contact_name = excluded.contact_name, seen_at = now();
          perform public.whatsapp_conversation(ch.id, v_ids, r ->> 'phone', r ->> 'user', null, false);
        end if;

      elsif r ->> 'kind' = 'number' then
        perform public.whatsapp_conversation(ch.id, v_ids, r ->> 'phone', r ->> 'user', null, false);
        -- The old number may get a new owner one day: it no longer finds this chat.
        if public.whatsapp_is_phone(r ->> 'phone') then
          delete from public.whatsapp_ids where channel_id = ch.id and wa_id = any(v_ids)
             and public.whatsapp_is_phone(wa_id) and wa_id <> r ->> 'phone';
        end if;
      end if;
    end loop;
    if ch.last_webhook_at is null or ch.last_webhook_at < now() - interval '5 minutes' then
      update public.connected_channels set last_webhook_at = now() where id = ch.id;
    end if;
  end loop;
  return v_n;
end $$;

create or replace function public.whatsapp_import(p_phone text, p_threads jsonb, p_progress integer default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  ch public.connected_channels;
  t jsonb;
  v_conv uuid;
  v_got uuid[];
  v_one uuid;
  v_n integer := 0;
begin
  for ch in select * from public.connected_channels
             where provider::text = 'whatsapp' and external_id = p_phone and status in ('connected', 'inactive')
  loop
    v_n := v_n + 1;
    perform pg_advisory_xact_lock(hashtextextended('whatsapp:' || ch.id::text, 0));
    for t in select * from jsonb_array_elements(coalesce(p_threads, '[]')) loop
      continue when coalesce(jsonb_array_length(t -> 'messages'), 0) = 0;
      v_conv := public.whatsapp_conversation(ch.id, array(select jsonb_array_elements_text(coalesce(t -> 'ids', '[]'))),
                                             t ->> 'phone', t ->> 'user', t ->> 'name', true);
      continue when v_conv is null;
      with added as (
        insert into public.messages (conversation_id, external_id, direction, body, attachments, sent_at, status, source, delivery, extra)
        select distinct on (m.id) v_conv, m.id, m.dir, coalesce(m.body, ''), coalesce(m.attachments, '[]'), to_timestamp(m.at),
               case when m.failed then 'failed' else 'sent' end, 'import', case when m.dir = 'out' and not coalesce(m.failed, false) then coalesce(m.delivery, 'sent') end,
               case when coalesce(m.reply_to, '') <> '' then jsonb_build_object('reply_to', m.reply_to) end
          from jsonb_to_recordset(t -> 'messages') as m(id text, dir text, at double precision, body text, attachments jsonb, delivery text, failed boolean, reply_to text)
         where coalesce(m.id, '') <> '' and m.at is not null and m.dir in ('in', 'out')
         order by m.id, (m.attachments @> '[{"type":"placeholder"}]')
        on conflict (conversation_id, external_id) do update
          -- The file of a message that first came without it.
          set attachments = excluded.attachments, body = case when excluded.body <> '' then excluded.body else messages.body end
          where messages.attachments @> '[{"type":"placeholder"}]' and not excluded.attachments @> '[{"type":"placeholder"}]'
        returning id, attachments
      )
      select array_agg(id) into v_got from added where jsonb_path_exists(attachments, '$[*].media_id');
      foreach v_one in array coalesce(v_got, '{}') loop
        perform public.whatsapp_media_job(ch.id, v_one);
      end loop;
      update public.conversations c
         set last_message_at = greatest(c.last_message_at, (select max(sent_at) from public.messages where conversation_id = v_conv))
       where c.id = v_conv;
    end loop;
    if p_progress is not null then
      update public.connected_channels set metadata = metadata || jsonb_build_object('waHistory',
        case when p_progress >= 100 then 'done' else 'importing' end, 'waHistoryPercent', p_progress)
       where id = ch.id;
    end if;
  end loop;
  return v_n;
end $$;
