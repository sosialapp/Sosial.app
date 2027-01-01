-- P364 · WhatsApp in the inbox and the CRM (docs/whatsapp-crm-plan.md, step 2).
--
-- One connected_channels row per business number: external_id is Meta's phone
-- number id. The whatsapp-webhook function turns Meta's updates into plain
-- rows and hands them to whatsapp_ingest / whatsapp_import here, so finding
-- the chat, the unread count, the reply window, delivery marks and the cost
-- counter all happen in one transaction, and an update sent twice changes
-- nothing. The worker sends (whatsapp_send_start / whatsapp_send_result) and
-- saves files. Ultimate only for now, like the rest of the CRM.

/* ------------------------------- messages -------------------------------- */

alter table public.messages
  add column if not exists source text,    -- 'phone' = sent from the WhatsApp Business app, 'import' = older chat
  add column if not exists delivery text,  -- sent, delivered, read
  add column if not exists error text,     -- why it could not be sent, in plain words
  add column if not exists extra jsonb;    -- reactions, edited, deleted, the job that sent it

alter table public.messages drop constraint if exists messages_source_check;
alter table public.messages add constraint messages_source_check check (source in ('phone', 'import')) not valid;
alter table public.messages drop constraint if exists messages_delivery_check;
alter table public.messages add constraint messages_delivery_check check (delivery in ('sent', 'delivered', 'read')) not valid;

create index if not exists messages_pending on public.messages (sent_at) where status = 'pending';

-- An imported chat is history: it never counts as waiting and never opens the
-- time to reply. A reply that failed did not answer anyone.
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
                   where m.conversation_id = cv.id and m.direction = 'out' and m.status <> 'failed') as last_out
            from public.conversations cv
           where cv.id = any(p_ids)
        ) t
    ) s
   where c.id = s.id
     and (c.last_in_at, c.last_out_at, c.waiting_since) is distinct from (s.last_in, s.last_out, s.waiting);
$$;

-- Keep in step with replyClosesAt() in apps/web/src/lib/customerCards.ts.
create or replace function public.reply_closes_at(p_platform text, p_last_in timestamptz)
returns timestamptz language sql immutable as $$
  select case
    when p_platform in ('facebook', 'instagram', 'whatsapp') then p_last_in + interval '24 hours'
    when p_platform = 'tiktok_business' then p_last_in + interval '48 hours'
  end;
$$;

-- No automatic answers on WhatsApp yet: each one can cost the business money.
create or replace function public.enqueue_auto_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_argv[0] = 'message' and exists (
    select 1 from public.conversations c
     where c.id = (to_jsonb(new) ->> 'conversation_id')::uuid and c.platform = 'whatsapp'
  ) then
    return new;
  end if;
  begin
    insert into public.job_queue (kind, payload, run_at, idempotency_key)
    values (
      'auto_reply',
      jsonb_build_object('target_kind', tg_argv[0], 'target_id', new.id),
      now(),
      'auto_reply:' || tg_argv[0] || ':' || new.id::text
    )
    on conflict (idempotency_key) do nothing;
  exception when others then
    raise warning 'auto_reply enqueue failed for % %: %', tg_argv[0], new.id, sqlerrm;
  end;
  return new;
end $$;

/* --------------------------------- tables --------------------------------- */

-- Every id WhatsApp uses for one person (phone number, user id), so that any
-- of them finds the same chat. Rows without a chat are saved contacts.
create table if not exists public.whatsapp_ids (
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  wa_id text not null,
  conversation_id uuid references public.conversations(id) on delete cascade,
  contact_name text,
  seen_at timestamptz not null default now(),
  primary key (channel_id, wa_id)
);
create index if not exists whatsapp_ids_conversation on public.whatsapp_ids (conversation_id);

-- One row per delivered message Meta counts. Kept per number, not per channel:
-- the free replies belong to the number, whichever workspace sent them.
create table if not exists public.whatsapp_usage (
  message_id text primary key,
  phone_id text not null,
  month text not null,                 -- 2026-12, in the number's time zone
  at timestamptz not null default now(),
  category text not null,              -- service, utility, marketing, ...
  kind text not null check (kind in ('free_tier', 'free', 'charged')),
  market text not null,
  cost numeric not null default 0,
  currency text not null default 'USD'
);
create index if not exists whatsapp_usage_month on public.whatsapp_usage (phone_id, month, kind);

-- Meta's price lists: { "Malaysia": [marketing, everything else], ... }
create table if not exists public.whatsapp_rates (
  currency text not null,
  starts_on date not null,
  rates jsonb not null,
  primary key (currency, starts_on)
);

-- Which market a phone number (calling code) or user id (country) belongs to.
create table if not exists public.whatsapp_markets (
  prefix text primary key,
  market text not null
);

alter table public.whatsapp_ids enable row level security;
alter table public.whatsapp_usage enable row level security;
alter table public.whatsapp_rates enable row level security;
alter table public.whatsapp_markets enable row level security;
revoke all on public.whatsapp_ids, public.whatsapp_usage, public.whatsapp_rates, public.whatsapp_markets from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_ids, public.whatsapp_usage, public.whatsapp_rates, public.whatsapp_markets to service_role;

/* ------------------------- connecting: who and how many ------------------- */

create or replace function public.whatsapp_numbers_used(p_workspace uuid, p_skip uuid default null)
returns integer language sql stable security definer set search_path = public as $$
  select count(*)::int
    from public.connected_channels c
    join public.workspaces w on w.id = c.workspace_id
   where w.owner_id = (select owner_id from public.workspaces where id = p_workspace)
     and c.provider::text = 'whatsapp'
     and c.status in ('connected', 'inactive')
     and (p_skip is null or c.id <> p_skip);
$$;

-- Meta's updates are filed by phone number id, so a row for a number is the
-- right to read its chats. Only the server may make one, after Meta itself
-- said the number belongs to the person connecting it.
create or replace function public.whatsapp_channel_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_signed_in boolean := coalesce(auth.role(), '') in ('authenticated', 'anon');
  v_limit integer;
  v_same uuid;
begin
  if tg_op = 'UPDATE' then
    if v_signed_in and (
      new.provider is distinct from old.provider
      or new.external_id is distinct from old.external_id
      or new.workspace_id is distinct from old.workspace_id
      or (new.status in ('connected', 'inactive') and old.status not in ('connected', 'inactive'))
    ) then
      raise exception 'Connect WhatsApp from the WhatsApp page.' using errcode = '42501';
    end if;
    if new.status not in ('connected', 'inactive') or old.status in ('connected', 'inactive') then
      return new;
    end if;
    v_same := old.id;
  else
    if v_signed_in then
      raise exception 'Connect WhatsApp from the WhatsApp page.' using errcode = '42501';
    end if;
    select id into v_same from public.connected_channels
     where workspace_id = new.workspace_id and provider = new.provider and external_id = new.external_id;
    -- Connected again: the update that follows is checked above.
    if v_same is not null then return new; end if;
  end if;

  if not public.crm_allowed(new.workspace_id)
     or coalesce((select is_payg from public.workspaces where id = new.workspace_id), false) then
    raise exception 'WHATSAPP_LIMIT: WhatsApp is part of the Ultimate plan.' using errcode = 'P0001';
  end if;
  v_limit := public.workspace_limit(new.workspace_id, 'whatsapp_numbers')::integer;
  if v_limit is not null and public.whatsapp_numbers_used(new.workspace_id, v_same) >= v_limit then
    raise exception 'WHATSAPP_LIMIT: Your plan includes % WhatsApp number%. Disconnect one to add another.',
      v_limit, case when v_limit = 1 then '' else 's' end using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists connected_channels_whatsapp_new on public.connected_channels;
create trigger connected_channels_whatsapp_new before insert on public.connected_channels
  for each row when (new.provider::text = 'whatsapp') execute function public.whatsapp_channel_guard();
drop trigger if exists connected_channels_whatsapp_change on public.connected_channels;
create trigger connected_channels_whatsapp_change before update of provider, external_id, workspace_id, status on public.connected_channels
  for each row when (new.provider::text = 'whatsapp' or old.provider::text = 'whatsapp') execute function public.whatsapp_channel_guard();

/* ------------------------------ finding a chat ---------------------------- */

create or replace function public.whatsapp_is_phone(p_id text)
returns boolean language sql immutable as $$ select coalesce(p_id ~ '^[0-9]{5,20}$', false) $$;

-- The chat of a person known by any of p_ids, made when there is none.
-- p_phone / p_user: the ids to answer to; p_name: their WhatsApp name.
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

/* ------------------------------ cost counter ------------------------------ */

create or replace function public.whatsapp_market(p_id text)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select market from public.whatsapp_markets
      where case when public.whatsapp_is_phone(p_id) then starts_with(p_id, prefix) else prefix = upper(split_part(p_id, '.', 1)) end
      order by length(prefix) desc limit 1),
    'Other');
$$;

-- What one message costs, from the newest list that had started by then.
create or replace function public.whatsapp_price(p_currency text, p_market text, p_category text, p_at timestamptz)
returns numeric language sql stable security definer set search_path = public as $$
  select (coalesce(r.rates -> p_market, r.rates -> 'Other') ->> case when p_category like 'marketing%' then 0 else 1 end)::numeric
    from public.whatsapp_rates r
   where r.currency = p_currency and r.starts_on <= p_at::date
   order by r.starts_on desc limit 1;
$$;

create or replace function public.whatsapp_count_message(p_channel public.connected_channels, p_message text, p_to text, p_pricing jsonb, p_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_category text := lower(coalesce(p_pricing ->> 'category', 'service'));
  v_kind text := case
    when p_pricing ->> 'type' = 'regular' then 'charged'
    when p_pricing ->> 'subtype' = 'free_tier' then 'free_tier'
    else 'free' end;
  v_market text := public.whatsapp_market(p_to);
  v_currency text := upper(coalesce(nullif(p_channel.metadata ->> 'waCurrency', ''), 'USD'));
  v_zone text := coalesce(nullif(p_channel.metadata ->> 'waZone', ''), 'UTC');
  v_month text;
  v_cost numeric := 0;
  v_new integer;
  v_used integer;
  v_mark integer;
begin
  begin
    v_month := to_char(p_at at time zone v_zone, 'YYYY-MM');
  exception when others then
    v_month := to_char(p_at at time zone 'UTC', 'YYYY-MM');
  end;
  if v_kind = 'charged' then
    v_cost := public.whatsapp_price(v_currency, v_market, v_category, p_at);
    if v_cost is null then
      v_currency := 'USD';
      v_cost := coalesce(public.whatsapp_price('USD', v_market, v_category, p_at), 0);
    end if;
  end if;
  insert into public.whatsapp_usage (message_id, phone_id, month, at, category, kind, market, cost, currency)
  values (p_message, p_channel.external_id, v_month, p_at, v_category, v_kind, v_market, v_cost, v_currency)
  on conflict (message_id) do nothing;
  get diagnostics v_new = row_count;
  if v_new = 0 or v_kind = 'free' then return; end if;

  -- Say so at 800 and at 1,000 free replies, once a month each.
  select count(*) into v_used from public.whatsapp_usage
   where phone_id = p_channel.external_id and month = v_month and kind = 'free_tier';
  v_mark := case when v_used >= 1000 or (v_kind = 'charged' and v_category = 'service') then 1000 when v_used >= 800 then 800 end;
  if v_mark is null then return; end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  select c.workspace_id, a.user_id, 'whatsapp_usage',
         case v_mark when 800 then '800 of 1,000 free WhatsApp replies used' else 'All 1,000 free WhatsApp replies used' end,
         case v_mark
           when 800 then coalesce(c.display_name, 'Your number') || ' has 200 left this month. After that Meta charges for each reply. Without a card on Meta, replies stop.'
           else 'Meta now charges ' || coalesce(c.display_name, 'your number') || ' for each reply until next month. Without a card on Meta, replies are not delivered.' end,
         '/crm/whatsapp?notice=' || v_mark || '-' || c.id || '-' || v_month
    from public.connected_channels c
    cross join lateral public.notif_admins(c.workspace_id) a
   where c.provider::text = 'whatsapp' and c.external_id = p_channel.external_id and c.status in ('connected', 'inactive')
     and not exists (select 1 from public.notifications n
                      where n.user_id = a.user_id and n.kind = 'whatsapp_usage'
                        and n.href = '/crm/whatsapp?notice=' || v_mark || '-' || c.id || '-' || v_month);
end $$;

/* -------------------------- what the webhook hands in --------------------- */

create or replace function public.whatsapp_media_job(p_channel uuid, p_message uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('whatsapp_media', jsonb_build_object('channel_id', p_channel, 'message_id', p_message), now(),
          'whatsapp_media:' || p_message::text || ':' || (extract(epoch from clock_timestamp()) * 1000)::bigint)
  on conflict (idempotency_key) do nothing;
$$;

create or replace function public.whatsapp_drop_files(p_channel uuid, p_attachments jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'whatsapp_media', jsonb_build_object('channel_id', p_channel, 'remove', jsonb_agg(a ->> 'path')), now(),
         'whatsapp_media:remove:' || md5(string_agg(a ->> 'path', ','))
    from jsonb_array_elements(coalesce(p_attachments, '[]')) a
   where coalesce(a ->> 'path', '') <> ''
  having count(*) > 0
  on conflict (idempotency_key) do nothing;
$$;

/**
 * p_rows, in order, each with a "kind":
 *   message   id, dir, at, body, attachments, source?, ids, phone, user, name
 *   edit      target, body, attachments?, ids        revoke   target, ids
 *   reaction  target, emoji, dir, ids
 *   status    id, ref?, status, at, error?, to, pricing?
 *   contact   ids, phone, name, remove?              number   ids (all old and new), phone, user
 * Every workspace that has this number gets the same rows. Returns how many.
 */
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
        insert into public.messages (conversation_id, external_id, direction, body, attachments, sent_at, status, source, delivery)
        values (v_conv, r ->> 'id', r ->> 'dir', coalesce(r ->> 'body', ''), coalesce(r -> 'attachments', '[]'), v_at, 'sent',
                nullif(r ->> 'source', ''), case when r ->> 'dir' = 'out' then 'sent' end)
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

/**
 * Older chats from the phone, whole threads at a time. p_threads:
 *   [{ ids, phone, user, name, messages: [{ id, dir, at, body, attachments, delivery, failed }] }]
 * Never unread, never waiting, no notifications (source 'import').
 */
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
        insert into public.messages (conversation_id, external_id, direction, body, attachments, sent_at, status, source, delivery)
        select distinct on (m.id) v_conv, m.id, m.dir, coalesce(m.body, ''), coalesce(m.attachments, '[]'), to_timestamp(m.at),
               case when m.failed then 'failed' else 'sent' end, 'import', case when m.dir = 'out' and not coalesce(m.failed, false) then coalesce(m.delivery, 'sent') end
          from jsonb_to_recordset(t -> 'messages') as m(id text, dir text, at double precision, body text, attachments jsonb, delivery text, failed boolean)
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

-- The owner said no to sharing older chats, or Meta has none to give.
create or replace function public.whatsapp_history_state(p_phone text, p_state text)
returns void language sql security definer set search_path = public as $$
  update public.connected_channels set metadata = metadata || jsonb_build_object('waHistory', p_state)
   where provider::text = 'whatsapp' and external_id = p_phone;
$$;

-- Meta says an account stopped working with Sosial, or works again.
create or replace function public.whatsapp_account_state(p_waba text, p_reason text)
returns integer language plpgsql security definer set search_path = public as $$
declare
  ch record;
  n integer := 0;
begin
  if p_reason is null then
    update public.connected_channels set status = 'connected', last_error = null, metadata = metadata - 'waOff'
     where provider::text = 'whatsapp' and metadata ->> 'wabaId' = p_waba and status = 'expired' and metadata ? 'waOff';
    get diagnostics n = row_count;
    return n;
  end if;
  for ch in
    update public.connected_channels
       set status = 'expired', last_error = p_reason, metadata = metadata || jsonb_build_object('waOff', now())
     where provider::text = 'whatsapp' and metadata ->> 'wabaId' = p_waba and status in ('connected', 'inactive')
    returning id, workspace_id
  loop
    n := n + 1;
    perform public.notify_channel_expired(ch.workspace_id, ch.id, 'whatsapp', p_reason);
  end loop;
  return n;
end $$;

-- p62 with the network's right name, and a link to the page that can fix it.
create or replace function public.notify_channel_expired(
  p_workspace_id uuid,
  p_channel_id uuid,
  p_provider text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin_id uuid;
  v_href text := case p_provider when 'whatsapp' then '/crm/whatsapp?expired=' else '/channels?expired=' end || p_channel_id::text;
begin
  -- One row per channel per day (UTC): re-alerts daily while dead, not hourly.
  if exists (
    select 1 from public.notifications
    where kind = 'channel_expired'
      and href = v_href
      and created_at >= date_trunc('day', now())
  ) then
    return;
  end if;

  for v_admin_id in
    select user_id from public.notif_admins(p_workspace_id)
  loop
    insert into public.notifications (workspace_id, user_id, kind, title, body, href)
    values (
      p_workspace_id,
      v_admin_id,
      'channel_expired',
      (case p_provider
        when 'x' then 'X'
        when 'instagram' then 'Instagram'
        when 'threads' then 'Threads'
        when 'bluesky' then 'Bluesky'
        when 'facebook' then 'Facebook'
        when 'tiktok' then 'TikTok'
        when 'youtube' then 'YouTube'
        when 'linkedin' then 'LinkedIn'
        when 'pinterest' then 'Pinterest'
        when 'mastodon' then 'Mastodon'
        when 'telegram' then 'Telegram'
        when 'discord' then 'Discord'
        when 'wordpress' then 'WordPress'
        when 'devto' then 'DEV'
        when 'hashnode' then 'Hashnode'
        when 'ghost' then 'Ghost'
        when 'vk' then 'VK'
        when 'gmb' then 'Google Business'
        when 'whatsapp' then 'WhatsApp'
        when 'tiktok_business' then 'TikTok'
        else initcap(p_provider)
      end) || ' needs reconnecting',
      coalesce(nullif(p_reason, ''), 'The connection expired, scheduled posts to this channel will fail until you reconnect it.'),
      v_href
    );
  end loop;
end;
$$;

/* --------------------------------- sending -------------------------------- */

/**
 * The worker calls this once per job, before it talks to Meta. The message
 * shows in the chat at once. A job that comes back finds its own row and must
 * not send again: nobody can tell whether the first try reached the customer.
 *   { again: true } | { message, refused: true } | { message, phone, user }
 */
create or replace function public.whatsapp_send_start(p_conversation uuid, p_job bigint, p_text text)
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
  insert into public.messages (conversation_id, direction, body, sent_at, status, error, extra)
  values (v_conv.id, 'out', p_text, now(), case when v_no is null then 'pending' else 'failed' end, v_no, jsonb_build_object('job', p_job))
  returning id into v_id;
  if v_no is not null then return jsonb_build_object('message', v_id, 'refused', true); end if;
  return jsonb_build_object(
    'message', v_id,
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1));
end $$;

create or replace function public.whatsapp_send_result(p_message uuid, p_external text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv uuid;
begin
  if p_error is null then
    -- A delivery mark may already have arrived and filled this in.
    update public.messages set status = 'sent', external_id = coalesce(external_id, p_external), delivery = coalesce(delivery, 'sent'), error = null
     where id = p_message and status <> 'failed' returning conversation_id into v_conv;
    update public.conversations set last_message_at = greatest(last_message_at, now()), unread_count = 0 where id = v_conv;
  else
    update public.messages set status = 'failed', error = p_error where id = p_message and status = 'pending' returning conversation_id into v_conv;
  end if;
  if v_conv is not null then perform public.refresh_conversation_reply_state(array[v_conv]); end if;
end $$;

-- The worker saved a file (or could not). False = the message is gone.
create or replace function public.whatsapp_media_done(p_message uuid, p_media text, p_patch jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.messages
     set attachments = (select jsonb_agg(case when a ->> 'media_id' = p_media then a || p_patch else a end order by i)
                          from jsonb_array_elements(attachments) with ordinality x(a, i))
   where id = p_message and jsonb_path_exists(attachments, '$[*] ? (@.media_id == $m)', jsonb_build_object('m', p_media));
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- p364: WhatsApp allows 4,096 characters, and answering customers all day is
-- what it is for, so the hourly and daily caps are higher there.
create or replace function public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text, p_api_payg boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_wa boolean;
begin
  select workspace_id, provider::text = 'whatsapp' into v_ws, v_wa from public.connected_channels where id = p_channel;
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > (case when v_wa then 4096 else 2000 end) then
    raise exception 'invalid_message';
  end if;
  if v_ws is null then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(v_ws, p_channel, 'social_dm', 'direct messages',
    case when v_wa then 600 else 60 end, case when v_wa then 5000 else 600 end);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_message',
    jsonb_build_object(
      'channel_id', p_channel,
      'conversation_id', p_conversation,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'send_message:' || gen_random_uuid()::text
  );
end $$;

/* ------------------------------ the page's numbers ------------------------ */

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
               'wabaId', c.metadata ->> 'wabaId'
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

/* ------------------------------- looking after ---------------------------- */

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind in (
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars', 'send_push',
  'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment', 'meta_subscribe', 'moderate_comment',
  'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts', 'delete_channel_post', 'send_private_reply',
  'start_conversation', 'sync_mentions', 'zap_daily', 'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post',
  'sync_shop_orders', 'cleanup_files', 'whatsapp_media', 'whatsapp_check')) not valid;

create or replace function public.whatsapp_upkeep()
returns void language plpgsql security definer set search_path = public as $$
declare v_ids uuid[];
begin
  -- Sent, but Meta never said so.
  with lost as (
    update public.messages m
       set status = 'failed', error = 'We could not confirm this was sent. Check your phone before you send it again.'
      from public.conversations c
     where m.status = 'pending' and m.sent_at < now() - interval '10 minutes'
       and c.id = m.conversation_id and c.platform = 'whatsapp'
    returning m.conversation_id)
  select array_agg(distinct conversation_id) into v_ids from lost;
  if v_ids is not null then perform public.refresh_conversation_reply_state(v_ids); end if;

  -- Card, verification, health and login of each number, once a day, spread out.
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'whatsapp_check', jsonb_build_object('channel_id', c.id), now() + make_interval(mins => (random() * 360)::int),
         'whatsapp_check:' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD')
    from public.connected_channels c
   where c.provider::text = 'whatsapp' and c.status in ('connected', 'inactive')
  on conflict (idempotency_key) do nothing;
end $$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('sosial-whatsapp-upkeep', '*/5 * * * *', 'select public.whatsapp_upkeep()');
  end if;
end $$;

-- A gone channel takes its files with it; the folder needs the workspace too.
create or replace function public.enqueue_file_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'cleanup_files',
         jsonb_strip_nulls(jsonb_build_object('owner', tg_argv[0], 'id', old.id, 'workspace_id', to_jsonb(old) ->> 'workspace_id')),
         now() + p.wait,
         'cleanup_files:' || tg_argv[0] || ':' || old.id::text || ':' || p.n
    -- Again after two hours: an upload link handed out just before the delete
    -- still works for an hour.
    from (values (1, interval '0'), (2, interval '2 hours')) p(n, wait)
   where p.n = 1 or tg_argv[0] = 'workspace'
  on conflict (idempotency_key) do nothing;
  return null;
end $$;

drop trigger if exists channels_file_cleanup on public.connected_channels;
create trigger channels_file_cleanup after delete on public.connected_channels
  for each row when (old.provider::text in ('telegram', 'whatsapp')) execute function public.enqueue_file_cleanup('channel');

create or replace function public.whatsapp_forget_number()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.whatsapp_usage u where u.phone_id = old.external_id
     and not exists (select 1 from public.connected_channels c where c.provider::text = 'whatsapp' and c.external_id = old.external_id);
  return null;
end $$;
drop trigger if exists channels_whatsapp_forget on public.connected_channels;
create trigger channels_whatsapp_forget after delete on public.connected_channels
  for each row when (old.provider::text = 'whatsapp') execute function public.whatsapp_forget_number();

-- Other networks give the chats back on the next sync. WhatsApp never does, so
-- a disconnected number keeps its chats 90 days instead of 7.
create or replace function public.purge_dead_channel_inbox(p_grace interval default '7 days')
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
begin
  select coalesce(array_agg(id), '{}') into v_ids
    from public.connected_channels
   where status not in ('connected', 'inactive')
     and dead_since is not null
     and dead_since < now() - case when provider::text = 'whatsapp' then greatest(p_grace, interval '90 days') else p_grace end;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'cleanup_files', jsonb_build_object('owner', 'chats', 'id', c.id, 'workspace_id', c.workspace_id), now(),
         'cleanup_files:chats:' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD')
    from public.connected_channels c
   where c.id = any(v_ids) and c.provider::text = 'whatsapp'
     and exists (select 1 from public.conversations v where v.channel_id = c.id)
  on conflict (idempotency_key) do nothing;

  delete from public.auto_reply_events where channel_id = any(v_ids);
  delete from public.comments          where channel_id = any(v_ids);
  delete from public.comment_posts     where channel_id = any(v_ids);
  delete from public.conversations     where channel_id = any(v_ids);  -- messages cascade
  delete from public.whatsapp_ids      where channel_id = any(v_ids);
  delete from public.channel_messages  where channel_id = any(v_ids);
  delete from public.platform_comments where channel_id = any(v_ids);
  -- Start the next sync from scratch if the channel comes back.
  update public.connected_channels set comments_cursor = null where id = any(v_ids);

  return cardinality(v_ids);
end $$;

/* --------------------------------- markets -------------------------------- */

insert into public.whatsapp_markets (prefix, market)
select p, m from (
  values
    ('Argentina', 'AR 54'),
    ('Bangladesh', 'BD 880'),
    ('Brazil', 'BR 55'),
    ('Chile', 'CL 56'),
    ('Colombia', 'CO 57'),
    ('Egypt', 'EG 20'),
    ('France', 'FR 33'),
    ('Germany', 'DE 49'),
    ('Hong Kong', 'HK 852'),
    ('Hungary', 'HU 36'),
    ('India', 'IN 91'),
    ('Indonesia', 'ID 62'),
    ('Israel', 'IL 972'),
    ('Iraq', 'IQ 964'),
    ('Italy', 'IT 39'),
    ('Kazakhstan', 'KZ 76 77'),
    ('Kuwait', 'KW 965'),
    ('Malaysia', 'MY 60'),
    ('Mexico', 'MX 52'),
    ('Morocco', 'MA 212'),
    ('Nepal', 'NP 977'),
    ('Netherlands', 'NL 31'),
    ('Nigeria', 'NG 234'),
    ('Oman', 'OM 968'),
    ('Pakistan', 'PK 92'),
    ('Peru', 'PE 51'),
    ('Poland', 'PL 48'),
    ('Qatar', 'QA 974'),
    ('Romania', 'RO 40'),
    ('Russia', 'RU 7'),
    ('Saudi Arabia', 'SA 966'),
    ('Singapore', 'SG 65'),
    ('Sri Lanka', 'LK 94'),
    ('South Africa', 'ZA 27'),
    ('Spain', 'ES 34'),
    ('Turkey', 'TR 90'),
    ('Ukraine', 'UA 380'),
    ('United Arab Emirates', 'AE 971'),
    ('United Kingdom', 'GB 44'),
    ('North America', 'CA 1 US'),
    ('Rest of Africa', 'DZ 213 AO 244 BJ 229 BW 267 BF 226 BI 257 CM 237 TD 235 CG 242 ER 291 ET 251 GA 241 GM 220 GH 233 GW 245 CI 225 KE 254 LS 266 LR 231 LY 218 MG 261 MW 265 ML 223 MR 222 MZ 258 NA 264 NE 227 RW 250 SN 221 SL 232 SO 252 SS 211 SD 249 SZ 268 TZ 255 TG 228 TN 216 UG 256 ZM 260 ZW 263'),
    ('Rest of Asia Pacific', 'AF 93 AU 61 KH 855 CN 86 JP 81 LA 856 MN 976 NZ 64 PG 675 PH 63 TW 886 TJ 992 TH 66 TM 993 UZ 998 VN 84'),
    ('Rest of Central & Eastern Europe', 'AL 355 AM 374 AZ 994 BY 375 BG 359 HR 385 CZ 420 GE 995 GR 30 LV 371 LT 370 MD 373 MK 389 RS 381 SK 421 SI 386'),
    ('Rest of Western Europe', 'AT 43 BE 32 DK 45 FI 358 IE 353 NO 47 PT 351 SE 46 CH 41'),
    ('Rest of Latin America', 'BO 591 CR 506 DO 1809 1829 1849 EC 593 SV 503 GT 502 HT 509 HN 504 JM 1658 1876 NI 505 PA 507 PY 595 PR 1787 1939 UY 598 VE 58'),
    ('Rest of Middle East', 'BH 973 JO 962 LB 961 YE 967'),
    ('Other', '1242 1246 1264 1268 1284 1340 1345 1441 1473 1649 1664 1670 1671 1684 1721 1758 1767 1784 1868 1869')
) v(m, codes), unnest(string_to_array(v.codes, ' ')) p
on conflict (prefix) do update set market = excluded.market;

/* --------------------------------- grants --------------------------------- */

revoke execute on function
  public.whatsapp_numbers_used(uuid, uuid), public.whatsapp_channel_guard(), public.whatsapp_conversation(uuid, text[], text, text, text, boolean),
  public.whatsapp_market(text), public.whatsapp_price(text, text, text, timestamptz),
  public.whatsapp_count_message(public.connected_channels, text, text, jsonb, timestamptz), public.whatsapp_media_job(uuid, uuid),
  public.whatsapp_drop_files(uuid, jsonb), public.whatsapp_ingest(text, jsonb), public.whatsapp_import(text, jsonb, integer),
  public.whatsapp_history_state(text, text), public.whatsapp_account_state(text, text), public.whatsapp_send_start(uuid, bigint, text),
  public.whatsapp_send_result(uuid, text, text), public.whatsapp_media_done(uuid, text, jsonb), public.whatsapp_upkeep(),
  public.whatsapp_forget_number(), public.whatsapp_overview(uuid)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_numbers_used(uuid, uuid), public.whatsapp_ingest(text, jsonb), public.whatsapp_import(text, jsonb, integer),
  public.whatsapp_history_state(text, text), public.whatsapp_account_state(text, text), public.whatsapp_send_start(uuid, bigint, text),
  public.whatsapp_send_result(uuid, text, text), public.whatsapp_media_done(uuid, text, jsonb)
  to service_role;
grant execute on function public.whatsapp_overview(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
