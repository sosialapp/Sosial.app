-- P281 - close the remaining PAYG gaps:
--   1. API-created comment replies honor api_payg and scrub their stored text.
--   2. BYO Meta/Threads apps store webhook verification/setup state.
begin;

alter table public.api_oauth_apps
  add column if not exists webhook_verify_token text,
  add column if not exists webhook_status text,
  add column if not exists webhook_error text,
  add column if not exists webhook_checked_at timestamptz;

drop function if exists public.enqueue_reply_comment(uuid, uuid, text);
create or replace function public.enqueue_reply_comment(
  p_channel uuid,
  p_comment uuid,
  p_text text,
  p_api_payg boolean default false
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'reply_comment',
    jsonb_build_object(
      'channel_id', p_channel,
      'comment_id', p_comment,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'reply_comment:' || gen_random_uuid()::text
  );
end;
$$;

revoke all on function public.enqueue_reply_comment(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.enqueue_reply_comment(uuid, uuid, text, boolean) to service_role;

create or replace function public.scrub_payg_job_payload()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_text text;
  v_conv uuid;
  v_channel uuid;
  v_req uuid;
  v_body text;
begin
  if new.status not in ('done', 'failed', 'dead')
     or coalesce((old.payload ->> 'api_payg')::boolean, false) is not true then
    return new;
  end if;
  v_text := old.payload ->> 'text';

  if new.kind = 'send_message' then
    v_conv := nullif(old.payload ->> 'conversation_id', '')::uuid;
    if v_conv is not null and v_text is not null then
      update public.messages
         set body = ''
       where conversation_id = v_conv and direction = 'out' and body = v_text;
    end if;
  elsif new.kind = 'reply_comment' then
    v_channel := nullif(old.payload ->> 'channel_id', '')::uuid;
    if v_channel is not null and v_text is not null then
      update public.comments
         set body = ''
       where channel_id = v_channel
         and is_own = true
         and body = v_text
         and created_at >= old.created_at - interval '1 minute';
    end if;
  elsif new.kind = 'send_private_reply' then
    v_channel := nullif(old.payload ->> 'channel_id', '')::uuid;
    if v_channel is not null and v_text is not null then
      update public.messages
         set body = ''
       where direction = 'out'
         and body = v_text
         and conversation_id in (select id from public.conversations where channel_id = v_channel);
    end if;
  elsif new.kind = 'start_conversation' then
    v_req := nullif(old.payload ->> 'request_id', '')::uuid;
    if v_req is not null then
      select body, conversation_id
        into v_body, v_conv
        from public.direct_message_requests
       where id = v_req;
      if v_conv is not null and v_body is not null then
        update public.messages
           set body = ''
         where conversation_id = v_conv and direction = 'out' and body = v_body;
      end if;
      update public.direct_message_requests set body = '' where id = v_req;
    end if;
  end if;

  update public.job_queue set payload = payload - 'text' where id = new.id;
  return new;
end;
$$;

commit;
notify pgrst, 'reload schema';
