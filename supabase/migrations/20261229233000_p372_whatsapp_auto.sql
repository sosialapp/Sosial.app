-- P372 · WhatsApp automatic replies: welcome, away, words and buttons.
-- The replies are one settings row per number; the worker picks the reply
-- (whatsappRules.ts) and whatsapp_auto_start checks what nobody can switch off:
-- quiet after a person answered, one reply per message, no loops, the monthly
-- limit and the 24 hours. A chat that only got automatic replies still waits
-- for a person. Safe to run again.

/* --------------------------------- tables --------------------------------- */

create table if not exists public.whatsapp_auto (
  channel_id uuid primary key references public.connected_channels(id) on delete cascade,
  is_on boolean not null default false,
  -- AutoConfig in apps/worker/src/whatsappRules.ts, which also cleans what it reads.
  config jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

-- Only chats where something was said about it. No row: replies as usual.
create table if not exists public.whatsapp_auto_chats (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  -- customer: they wrote "stop". person: they asked for one. team: switched off here.
  stopped text check (stopped in ('customer', 'person', 'team')),
  at timestamptz not null default now(),
  -- What people wrote before this no longer keeps the chat quiet.
  resumed_at timestamptz
);

-- One row per automatic reply. It keeps counting when its chat is gone.
create table if not exists public.whatsapp_auto_log (
  id bigint generated always as identity primary key,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  incoming uuid not null unique,       -- the customer's message it answers
  reply text not null,
  at timestamptz not null default now()
);
create index if not exists whatsapp_auto_log_month on public.whatsapp_auto_log (channel_id, at);
create index if not exists whatsapp_auto_log_chat on public.whatsapp_auto_log (conversation_id, at);

alter table public.whatsapp_auto enable row level security;
alter table public.whatsapp_auto_chats enable row level security;
alter table public.whatsapp_auto_log enable row level security;
revoke all on public.whatsapp_auto, public.whatsapp_auto_chats, public.whatsapp_auto_log from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_auto, public.whatsapp_auto_chats, public.whatsapp_auto_log to service_role;

/* --------------- changed: p364 and p370 with automatic replies ------------ */

-- Automatic replies answer nobody: the chat stays on Waiting.
create or replace function public.refresh_conversation_reply_state(p_ids uuid[])
returns void language sql security definer set search_path = public as $$
  update public.conversations c
     set last_in_at = s.last_in, last_out_at = s.last_out, waiting_since = s.waiting
    from (
      select t.id, t.last_in, t.last_out,
             (select min(m.sent_at) from public.messages m
               where m.conversation_id = t.id and m.direction = 'in' and m.source is distinct from 'import'
                 and m.sent_at > coalesce(greatest(t.last_out, t.handled_at), '-infinity'::timestamptz)) as waiting
        from (
          select cv.id, cv.handled_at,
                 (select max(m.sent_at) from public.messages m
                   where m.conversation_id = cv.id and m.direction = 'in' and m.source is distinct from 'import') as last_in,
                 (select max(m.sent_at) from public.messages m
                   where m.conversation_id = cv.id and m.direction = 'out' and m.status <> 'failed'
                     and not coalesce(m.extra ? 'auto', false)) as last_out
            from public.conversations cv
           where cv.id = any(p_ids)
        ) t
    ) s
   where c.id = s.id
     and (c.last_in_at, c.last_out_at, c.waiting_since) is distinct from (s.last_in, s.last_out, s.waiting);
$$;

create or replace function public.enqueue_auto_reply()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_channel uuid;
  v_kind text := tg_argv[0];
begin
  if v_kind = 'message' then
    select c.channel_id into v_channel from public.conversations c
     where c.id = (to_jsonb(new) ->> 'conversation_id')::uuid and c.platform = 'whatsapp';
    if v_channel is not null then
      -- WhatsApp has its own replies, and only when the owner switched them on.
      if to_jsonb(new) ->> 'source' = 'import' or not exists (select 1 from public.whatsapp_auto a where a.channel_id = v_channel and a.is_on) then
        return new;
      end if;
      v_kind := 'whatsapp';
    end if;
  end if;
  begin
    insert into public.job_queue (kind, payload, run_at, idempotency_key)
    values (
      'auto_reply',
      jsonb_build_object('target_kind', v_kind, 'target_id', new.id),
      now(),
      'auto_reply:' || tg_argv[0] || ':' || new.id::text
    )
    on conflict (idempotency_key) do nothing;
  exception when others then
    raise warning 'auto_reply enqueue failed for % %: %', tg_argv[0], new.id, sqlerrm;
  end;
  return new;
end $$;

-- Two chats that become one keep what was said about automatic replies.
create or replace function public.whatsapp_conversation(
  p_channel uuid, p_ids text[], p_phone text, p_user text, p_name text, p_make boolean
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_ids text[];
  v_convs uuid[];
  v_id uuid;
  v_other uuid;
  v_ws uuid;
  v_name text;
  v_who text;
  v_card uuid;
  v_dup uuid;
begin
  select array_agg(distinct i) into v_ids from unnest(p_ids || array[p_phone, p_user]) i where coalesce(i, '') <> '';
  if v_ids is null then return null; end if;

  -- The chat that already has a customer card wins, then the oldest one.
  select array_agg(t.id order by t.has_card desc, t.synced_at, t.id) into v_convs from (
    select c.id, c.synced_at, exists (
             select 1 from public.customer_cards k where k.channel_id = c.channel_id and k.customer_key = c.customer_key) as has_card
      from public.conversations c
     where c.id in (select conversation_id from public.whatsapp_ids where channel_id = p_channel and wa_id = any(v_ids))
  ) t;
  v_id := v_convs[1];

  if v_id is null then
    if not p_make then return null; end if;
    select workspace_id into v_ws from public.connected_channels where id = p_channel;
    v_who := coalesce(nullif(p_phone, ''), nullif(p_user, ''), v_ids[1]);
    insert into public.conversations (workspace_id, channel_id, platform, external_id, participant_external_id, unread_count)
    values (v_ws, p_channel, 'whatsapp', p_channel::text || ':' || coalesce(nullif(p_user, ''), v_who), v_who, 0)
    on conflict (workspace_id, platform, external_id) do update set channel_id = excluded.channel_id
    returning id into v_id;
  end if;

  -- Two chats turned out to be one person: keep the first, move the rest in.
  if cardinality(v_convs) > 1 then
    foreach v_other in array v_convs[2:] loop
      select k.id into v_dup from public.conversations c join public.customer_cards k
        on k.channel_id = c.channel_id and k.customer_key = c.customer_key where c.id = v_other;
      select k.id into v_card from public.conversations c join public.customer_cards k
        on k.channel_id = c.channel_id and k.customer_key = c.customer_key where c.id = v_id;
      if v_dup is not null and v_card is not null and v_dup <> v_card then
        update public.customer_notes set card_id = v_card where card_id = v_dup;
        update public.deals set card_id = v_card where card_id = v_dup;
      end if;
      delete from public.messages m where m.conversation_id = v_other and m.external_id is not null
        and exists (select 1 from public.messages x where x.conversation_id = v_id and x.external_id = m.external_id);
      update public.messages set conversation_id = v_id where conversation_id = v_other;
      update public.whatsapp_ids set conversation_id = v_id where conversation_id = v_other;
      update public.conversations a
         set unread_count = least(a.unread_count + b.unread_count, 200),
             last_message_at = greatest(a.last_message_at, b.last_message_at),
             handled_at = greatest(a.handled_at, b.handled_at)
        from public.conversations b where a.id = v_id and b.id = v_other;
      insert into public.whatsapp_auto_chats (conversation_id, stopped, at, resumed_at)
      select v_id, x.stopped, x.at, x.resumed_at from public.whatsapp_auto_chats x where x.conversation_id = v_other
      on conflict (conversation_id) do update set stopped = coalesce(whatsapp_auto_chats.stopped, excluded.stopped);
      update public.whatsapp_auto_log set conversation_id = v_id where conversation_id = v_other;
      delete from public.conversations where id = v_other;
      perform public.refresh_conversation_reply_state(array[v_id]);
    end loop;
  end if;

  insert into public.whatsapp_ids (channel_id, wa_id, conversation_id)
  select p_channel, i, v_id from unnest(v_ids) i
  on conflict (channel_id, wa_id) do update
    set conversation_id = excluded.conversation_id, seen_at = now()
    where whatsapp_ids.conversation_id is distinct from excluded.conversation_id
       or whatsapp_ids.seen_at < now() - interval '1 day';

  -- The name saved on the business's own phone comes first.
  select coalesce(
    (select contact_name from public.whatsapp_ids where conversation_id = v_id and contact_name is not null order by seen_at desc limit 1),
    nullif(btrim(p_name), ''),
    c.participant_name,
    case when public.whatsapp_is_phone(p_phone) then '+' || p_phone end,
    'WhatsApp user')
    into v_name from public.conversations c where c.id = v_id;
  update public.conversations
     set participant_name = v_name,
         participant_external_id = case when public.whatsapp_is_phone(p_phone) then p_phone else participant_external_id end
   where id = v_id
     and (participant_name is distinct from v_name
          or (public.whatsapp_is_phone(p_phone) and participant_external_id is distinct from p_phone));
  return v_id;
end $$;

-- As in p370, plus which button they pressed.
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
                nullif(jsonb_strip_nulls(jsonb_build_object('reply_to', nullif(r ->> 'reply_to', ''), 'press', nullif(r ->> 'press', ''))), '{}'))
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

create or replace function public.whatsapp_send_result(p_message uuid, p_external text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv uuid;
begin
  if p_error is null then
    -- A delivery mark may already have arrived and filled this in.
    update public.messages set status = 'sent', external_id = coalesce(external_id, p_external), delivery = coalesce(delivery, 'sent'), error = null
     where id = p_message and status <> 'failed' returning conversation_id into v_conv;
    update public.conversations set last_message_at = greatest(last_message_at, now()),
           -- An automatic reply did not read what they wrote.
           unread_count = case when (select extra ? 'auto' from public.messages where id = p_message) then unread_count else 0 end
     where id = v_conv;
  else
    update public.messages set status = 'failed', error = p_error where id = p_message and status = 'pending' returning conversation_id into v_conv;
  end if;
  if v_conv is not null then perform public.refresh_conversation_reply_state(array[v_conv]); end if;
end $$;

create or replace function public.whatsapp_overview(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_workspace_member(p_workspace) then
    raise exception 'You do not have access to this team.' using errcode = '42501';
  end if;
  if not public.crm_allowed(p_workspace) then
    raise exception 'WhatsApp is part of the Ultimate plan.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'limit', public.workspace_limit(p_workspace, 'whatsapp_numbers'),
    'used', public.whatsapp_numbers_used(p_workspace),
    'numbers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'phoneId', c.external_id, 'name', c.display_name, 'phone', c.handle, 'status', c.status, 'error', c.last_error,
               'connectedAt', c.connected_at, 'month', u.month,
               'freeUsed', u.free_used, 'charged', u.charged, 'cost', u.cost, 'currency', u.currency,
               'onPhone', coalesce((c.metadata ->> 'waOnPhone')::boolean, false),
               'card', c.metadata -> 'waCard', 'verified', c.metadata ->> 'waVerified', 'health', c.metadata -> 'waHealth',
               'firstAt', c.metadata ->> 'waFirstAt', 'history', c.metadata ->> 'waHistory', 'historyPercent', c.metadata -> 'waHistoryPercent',
               'wabaId', c.metadata ->> 'wabaId',
               'auto', coalesce((select a.is_on from public.whatsapp_auto a where a.channel_id = c.id), false)
             ) order by c.connected_at)
        from public.connected_channels c
        cross join lateral (
          select to_char(now() at time zone coalesce((select name from pg_timezone_names where name = c.metadata ->> 'waZone'), 'UTC'), 'YYYY-MM') as month
        ) z
        cross join lateral (
          select z.month,
                 count(*) filter (where x.kind = 'free_tier') as free_used,
                 count(*) filter (where x.kind = 'charged') as charged,
                 coalesce(sum(x.cost), 0) as cost,
                 coalesce(max(x.currency) filter (where x.kind = 'charged'), nullif(c.metadata ->> 'waCurrency', ''), 'USD') as currency
            from public.whatsapp_usage x where x.phone_id = c.external_id and x.month = z.month
        ) u
       where c.workspace_id = p_workspace and c.provider::text = 'whatsapp' and c.status <> 'revoked'
         and public.can_use_channel(c.id)), '[]'));
end $$;

/* ------------------------------ may it answer? ---------------------------- */

/**
 * off       the number has no automatic replies
 * customer  the customer wrote "stop"      team   switched off in this chat
 * person    waiting for a person           quiet  a person answered not long ago (until)
 * on        it may answer
 */
create or replace function public.whatsapp_auto_state(p_conversation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_auto public.whatsapp_auto;
  v_chat public.whatsapp_auto_chats;
  v_human timestamptz;
  v_until timestamptz;
begin
  select a.* into v_auto from public.whatsapp_auto a join public.conversations c on c.channel_id = a.channel_id where c.id = p_conversation;
  if not coalesce(v_auto.is_on, false) then return '{"state":"off"}'; end if;
  select * into v_chat from public.whatsapp_auto_chats where conversation_id = p_conversation;
  if v_chat.stopped in ('customer', 'team') then return jsonb_build_object('state', v_chat.stopped); end if;
  -- A person: anything sent that is not an automatic reply, from Sosial or the phone.
  select max(sent_at) into v_human from public.messages
   where conversation_id = p_conversation and direction = 'out' and status <> 'failed' and not coalesce(extra ? 'auto', false)
     and sent_at > coalesce(v_chat.resumed_at, '-infinity'::timestamptz);
  if v_chat.stopped = 'person' and (v_human is null or v_human < v_chat.at) then return '{"state":"person"}'; end if;
  v_until := v_human + make_interval(hours => case when v_auto.config ->> 'quiet' ~ '^[0-9]{1,4}$'
    then greatest(1, least(8760, (v_auto.config ->> 'quiet')::int)) else 12 end);
  if v_until > now() then return jsonb_build_object('state', 'quiet', 'until', v_until); end if;
  return '{"state":"on"}';
end $$;

-- When this month started for the number, in its own time zone.
create or replace function public.whatsapp_month(p_channel public.connected_channels, out month text, out starts timestamptz)
language plpgsql stable set search_path = public as $$
declare v_zone text := coalesce((select name from pg_timezone_names where name = p_channel.metadata ->> 'waZone'), 'UTC');
begin
  month := to_char(now() at time zone v_zone, 'YYYY-MM');
  starts := date_trunc('month', now() at time zone v_zone) at time zone v_zone;
end $$;

/* --------------------------------- sending -------------------------------- */

/**
 * The worker calls this before an automatic reply leaves. Every rule nobody
 * can switch off is checked here, under the number's lock, so two jobs at once
 * cannot both answer. One customer message gets one automatic reply at most.
 *   { again: true } | { no: why } | { message, phone, user }
 */
create or replace function public.whatsapp_auto_start(
  p_incoming uuid, p_job bigint, p_reply text, p_text text, p_extra jsonb default '{}', p_file jsonb default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversations;
  v_ch public.connected_channels;
  v_auto public.whatsapp_auto;
  v_state text;
  v_month text;
  v_starts timestamptz;
  v_sent integer;
  v_limit integer;
  v_free boolean;
  v_id uuid;
begin
  select c.* into v_conv from public.conversations c join public.messages m on m.conversation_id = c.id
   where m.id = p_incoming and m.direction = 'in' and c.platform = 'whatsapp';
  if v_conv.id is null then return '{"no":"gone"}'; end if;
  select * into v_ch from public.connected_channels where id = v_conv.channel_id;
  perform pg_advisory_xact_lock(hashtextextended('whatsapp:' || v_ch.id::text, 0));
  if exists (select 1 from public.whatsapp_auto_log where incoming = p_incoming) then return '{"again":true}'; end if;
  -- Read again: another job may have changed it while this one waited.
  select * into v_conv from public.conversations where id = v_conv.id;
  if v_conv.id is null then return '{"no":"gone"}'; end if;
  if v_ch.status <> 'connected' or not public.crm_allowed(v_ch.workspace_id) then return '{"no":"not connected"}'; end if;
  v_state := public.whatsapp_auto_state(v_conv.id) ->> 'state';
  if v_state <> 'on' then return jsonb_build_object('no', v_state); end if;
  if coalesce(v_conv.last_in_at, '-infinity') <= now() - interval '24 hours' then return '{"no":"too late"}'; end if;

  -- Two robots answering each other must run dry quickly.
  if (select count(*) filter (where at > now() - interval '1 hour') >= 10 or count(*) >= 30
        from public.whatsapp_auto_log where conversation_id = v_conv.id and at > now() - interval '1 day') then
    return '{"no":"loop"}';
  end if;

  select * into v_auto from public.whatsapp_auto where channel_id = v_ch.id;
  select w.month, w.starts into v_month, v_starts from public.whatsapp_month(v_ch) w;
  select count(*) into v_sent from public.whatsapp_auto_log where channel_id = v_ch.id and at >= v_starts;
  v_limit := case when v_auto.config ->> 'limit' ~ '^[0-9]{1,6}$' then (v_auto.config ->> 'limit')::int else 1000 end;
  v_free := not coalesce(v_auto.config -> 'paid' = 'true', false)
    and (select count(*) from public.whatsapp_usage where phone_id = v_ch.external_id and month = v_month and kind = 'free_tier') >= 1000;
  if v_sent >= v_limit or v_free then
    insert into public.notifications (workspace_id, user_id, kind, title, body, href)
    select v_ch.workspace_id, a.user_id, 'whatsapp_usage', 'Automatic WhatsApp replies stopped',
           case when v_free then 'The 1,000 free replies of ' || coalesce(v_ch.display_name, 'your number') || ' are used up. Automatic replies start again next month, or now if you allow paid ones.'
                else coalesce(v_ch.display_name, 'Your number') || ' reached your limit of ' || v_limit || ' automatic replies this month.' end,
           '/crm/whatsapp/replies?number=' || v_ch.id || '&notice=' || v_month
      from public.notif_admins(v_ch.workspace_id) a
     where not exists (select 1 from public.notifications n where n.user_id = a.user_id and n.kind = 'whatsapp_usage'
                          and n.href = '/crm/whatsapp/replies?number=' || v_ch.id || '&notice=' || v_month);
    return jsonb_build_object('no', case when v_free then 'free used' else 'limit' end);
  end if;

  insert into public.whatsapp_auto_log (channel_id, conversation_id, incoming, reply) values (v_ch.id, v_conv.id, p_incoming, left(p_reply, 60));
  insert into public.messages (conversation_id, direction, body, attachments, sent_at, status, extra)
  values (v_conv.id, 'out', p_text, case when p_file is null then '[]' else jsonb_build_array(p_file) end, now(), 'pending',
          coalesce(p_extra, '{}') || jsonb_build_object('job', p_job, 'auto', left(p_reply, 60)))
  returning id into v_id;
  return jsonb_build_object(
    'message', v_id,
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1));
end $$;

-- The customer wants a person, or no more automatic replies. Also when no
-- reply could be sent: the team must hear of it either way.
create or replace function public.whatsapp_auto_stop(p_incoming uuid, p_why text)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations; v_at timestamptz; v_new boolean;
begin
  select c.* into v_conv from public.conversations c join public.messages m on m.conversation_id = c.id where m.id = p_incoming and c.platform = 'whatsapp';
  if v_conv.id is null or p_why not in ('customer', 'person') then return; end if;
  select synced_at into v_at from public.messages where id = p_incoming;
  -- A job that comes back must not stop a chat the team started again since.
  insert into public.whatsapp_auto_chats (conversation_id, stopped, at) values (v_conv.id, p_why, now())
  on conflict (conversation_id) do update set stopped = excluded.stopped, at = excluded.at
    where coalesce(whatsapp_auto_chats.stopped, '') not in ('customer', excluded.stopped)
      and coalesce(whatsapp_auto_chats.resumed_at, '-infinity'::timestamptz) < v_at;
  v_new := found;
  if not v_new or p_why <> 'person' then return; end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  select v_conv.workspace_id, t.user_id, 'whatsapp_person', coalesce(v_conv.participant_name, 'A customer') || ' wants to talk to a person',
         'Automatic replies stopped in this WhatsApp chat. Answer it in Sosial or on your phone.', '/crm/chats?chat=' || v_conv.id
    from (select a.user_id from public.notif_admins(v_conv.workspace_id) a
          union
          select k.assigned_to from public.customer_cards k
           where k.channel_id = v_conv.channel_id and k.customer_key = v_conv.customer_key and k.assigned_to is not null
             and public.member_can_use_channel(k.assigned_to, k.channel_id)) t;
end $$;

/* ------------------------------ the settings page ------------------------- */

create or replace function public.whatsapp_auto_get(p_channel uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_ch public.connected_channels; v_auto public.whatsapp_auto; v_month text; v_starts timestamptz;
begin
  select * into v_ch from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if v_ch.id is null or not public.can_use_channel(v_ch.id) or not public.crm_allowed(v_ch.workspace_id) then
    raise exception 'You do not have access to this number.' using errcode = '42501';
  end if;
  select * into v_auto from public.whatsapp_auto where channel_id = p_channel;
  select w.month, w.starts into v_month, v_starts from public.whatsapp_month(v_ch) w;
  return jsonb_build_object(
    'id', v_ch.id, 'name', v_ch.display_name, 'phone', v_ch.handle, 'status', v_ch.status,
    'on', coalesce(v_auto.is_on, false), 'config', v_auto.config, 'savedAt', v_auto.updated_at,
    'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'),
    'freeUsed', (select count(*) from public.whatsapp_usage where phone_id = v_ch.external_id and month = v_month and kind = 'free_tier'),
    'sent', coalesce((select jsonb_object_agg(reply, n) from (
      select reply, count(*) as n from public.whatsapp_auto_log where channel_id = p_channel and at >= v_starts group by reply) t), '{}'));
end $$;

create or replace function public.whatsapp_auto_save(p_channel uuid, p_on boolean, p_config jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ch public.connected_channels; v_file jsonb;
begin
  select * into v_ch from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if v_ch.id is null or not public.can_use_channel(v_ch.id) or not public.crm_allowed(v_ch.workspace_id)
     or coalesce(public.workspace_role(v_ch.workspace_id)::text, '') not in ('owner', 'admin') then
    raise exception 'Only an owner or admin of your team can change automatic replies.' using errcode = '42501';
  end if;
  if p_on is null or jsonb_typeof(p_config) is distinct from 'object' or length(p_config::text) > 200000 then
    raise exception 'These replies could not be saved. Reload the page and try again.' using errcode = '22023';
  end if;
  -- A file must be this number's own.
  for v_file in select f from jsonb_path_query(p_config, '$.**.file') f where jsonb_typeof(f) = 'object' loop
    if split_part(coalesce(v_file ->> 'path', ''), '/', 2) <> v_ch.workspace_id::text or split_part(v_file ->> 'path', '/', 3) <> v_ch.id::text
       or v_file ->> 'path' like '%..%' then
      raise exception 'A file could not be read. Add it again.' using errcode = '22023';
    end if;
  end loop;
  insert into public.whatsapp_auto (channel_id, is_on, config, updated_at, updated_by) values (p_channel, p_on, p_config, now(), auth.uid())
  on conflict (channel_id) do update set is_on = excluded.is_on, config = excluded.config, updated_at = now(), updated_by = excluded.updated_by;
  return public.whatsapp_auto_get(p_channel);
end $$;

/** One chat, for whoever may answer it. p_on null only looks. */
create or replace function public.whatsapp_auto_chat(p_conversation uuid, p_on boolean default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null or not public.can_use_channel(v_conv.channel_id) or not public.crm_allowed(v_conv.workspace_id) then
    raise exception 'You do not have access to this chat.' using errcode = '42501';
  end if;
  if p_on is not null then
    insert into public.whatsapp_auto_chats (conversation_id, stopped, at, resumed_at)
    values (v_conv.id, case when p_on then null else 'team' end, now(), case when p_on then now() end)
    on conflict (conversation_id) do update set stopped = excluded.stopped, at = excluded.at, resumed_at = coalesce(excluded.resumed_at, whatsapp_auto_chats.resumed_at);
  end if;
  return public.whatsapp_auto_state(v_conv.id);
end $$;

/* --------------------------------- grants --------------------------------- */

revoke execute on function
  public.whatsapp_auto_state(uuid), public.whatsapp_month(public.connected_channels), public.whatsapp_auto_start(uuid, bigint, text, text, jsonb, jsonb),
  public.whatsapp_auto_stop(uuid, text), public.whatsapp_auto_get(uuid), public.whatsapp_auto_save(uuid, boolean, jsonb), public.whatsapp_auto_chat(uuid, boolean)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_auto_start(uuid, bigint, text, text, jsonb, jsonb), public.whatsapp_auto_stop(uuid, text) to service_role;
grant execute on function
  public.whatsapp_auto_get(uuid), public.whatsapp_auto_save(uuid, boolean, jsonb), public.whatsapp_auto_chat(uuid, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
