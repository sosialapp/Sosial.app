-- P276 - PAYG ephemeral message jobs: scrub content after send/failure.
begin;

create or replace function public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text, p_api_payg boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then raise exception 'invalid_message'; end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_message', jsonb_build_object('channel_id', p_channel, 'conversation_id', p_conversation, 'text', btrim(p_text), 'api_payg', coalesce(p_api_payg, false)), now(), 'send_message:' || gen_random_uuid()::text);
end $$;

create or replace function public.request_private_reply(p_comment uuid, p_text text, p_api_payg boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare c record; v_status text;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then raise exception 'invalid_message'; end if;
  select id, workspace_id, channel_id, platform, is_own, private_reply_at into c from public.comments where id = p_comment;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(c.workspace_id);
  if c.is_own then raise exception 'own_comment'; end if;
  if not (c.platform in ('facebook','instagram','bluesky','mastodon','telegram','vk') or (c.platform='x' and public.x_inbox_enabled())) then raise exception 'unsupported'; end if;
  if c.private_reply_at is not null and c.platform in ('facebook','instagram') then raise exception 'already_sent'; end if;
  select status into v_status from public.connected_channels where id = c.channel_id;
  if v_status is distinct from 'connected' then raise exception 'channel_not_connected'; end if;
  update public.comments set private_reply_requested_at = now(), private_reply_error = null where id = c.id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_private_reply', jsonb_build_object('comment_id', c.id, 'channel_id', c.channel_id, 'text', btrim(p_text), 'api_payg', coalesce(p_api_payg, false)), now(), 'send_private_reply:' || gen_random_uuid()::text);
end $$;

create or replace function public.request_start_conversation(p_channel uuid, p_recipient text, p_text text, p_api_payg boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare ch record; v_id uuid;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then raise exception 'invalid_message'; end if;
  if p_recipient is null or length(btrim(p_recipient)) = 0 or length(btrim(p_recipient)) > 200 then raise exception 'invalid_recipient'; end if;
  select id, workspace_id, provider, status into ch from public.connected_channels where id = p_channel;
  if not found then raise exception 'not_found'; end if;
  perform public.dm_sender_check(ch.workspace_id);
  if not (ch.provider in ('bluesky','mastodon','telegram','vk') or (ch.provider='x' and public.x_inbox_enabled())) then raise exception 'unsupported'; end if;
  if ch.status is distinct from 'connected' then raise exception 'channel_not_connected'; end if;
  insert into public.direct_message_requests (workspace_id, channel_id, recipient, body, created_by)
  values (ch.workspace_id, ch.id, btrim(p_recipient), btrim(p_text), auth.uid()) returning id into v_id;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('start_conversation', jsonb_build_object('request_id', v_id, 'api_payg', coalesce(p_api_payg, false)), now(), 'start_conversation:' || v_id::text);
  return v_id;
end $$;

create or replace function public.scrub_payg_job_payload()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_text text; v_conv uuid; v_channel uuid; v_req uuid; v_body text;
begin
  if new.status not in ('done','failed','dead') or coalesce((old.payload->>'api_payg')::boolean, false) is not true then return new; end if;
  v_text := old.payload->>'text';
  if new.kind = 'send_message' then
    v_conv := nullif(old.payload->>'conversation_id','')::uuid;
    if v_conv is not null and v_text is not null then
      update public.messages set body = '' where conversation_id = v_conv and direction = 'out' and body = v_text;
    end if;
  elsif new.kind = 'send_private_reply' then
    v_channel := nullif(old.payload->>'channel_id','')::uuid;
    if v_channel is not null and v_text is not null then
      update public.messages set body = '' where direction = 'out' and body = v_text
        and conversation_id in (select id from public.conversations where channel_id = v_channel);
    end if;
  elsif new.kind = 'start_conversation' then
    v_req := nullif(old.payload->>'request_id','')::uuid;
    if v_req is not null then
      select body, conversation_id into v_body, v_conv from public.direct_message_requests where id = v_req;
      if v_conv is not null and v_body is not null then
        update public.messages set body = '' where conversation_id = v_conv and direction = 'out' and body = v_body;
      end if;
      update public.direct_message_requests set body = '' where id = v_req;
    end if;
  end if;
  update public.job_queue set payload = payload - 'text' where id = new.id;
  return new;
end $$;

drop trigger if exists job_queue_scrub_payg on public.job_queue;
create trigger job_queue_scrub_payg after update of status on public.job_queue for each row execute function public.scrub_payg_job_payload();
commit;
notify pgrst, 'reload schema';
