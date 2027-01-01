-- P375 · WhatsApp templates (docs/whatsapp-power-plan.md, block 2): messages
-- Meta approved beforehand, the only ones that may go out when a customer has
-- not written for 24 hours. Meta keeps the templates per WhatsApp account; this
-- is our copy, refreshed by the page, by Meta's updates and once a day. Only the
-- server functions write here. Safe to run again.

create table if not exists public.whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  waba_id text not null,
  meta_id text not null,
  name text not null,
  language text not null,
  category text not null,              -- utility, marketing, authentication
  status text not null,                -- pending, approved, rejected, paused, disabled, ...
  reason text,                         -- Meta's code for a refusal
  advice text,                         -- and its own words about it
  quality text,                        -- green, yellow, red
  next_category text,                  -- Meta will change it to this one
  format text not null default 'positional',
  components jsonb not null default '[]',
  file jsonb,                          -- the photo, video or PDF on top, ready to send
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, waba_id, meta_id)
);
create index if not exists whatsapp_templates_waba on public.whatsapp_templates (waba_id, meta_id);
alter table public.whatsapp_templates enable row level security;
revoke all on public.whatsapp_templates from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_templates to service_role;

create or replace function public.whatsapp_template_title(p_name text)
returns text language sql immutable as $$
  select upper(left(t, 1)) || substr(t, 2) from (select btrim(replace(p_name, '_', ' ')) as t) x;
$$;

/* ------------------------- news from Meta, told once ---------------------- */

create or replace function public.whatsapp_template_news()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := public.whatsapp_template_title(new.name);
  v_title text;
  v_body text;
  v_channel uuid;
begin
  if new.status is distinct from old.status then
    if new.status = 'approved' then
      v_title := case when old.status in ('paused', 'disabled') then 'Template works again: ' else 'Template approved: ' end || v_name;
      v_body := 'You can send it now.';
    elsif new.status = 'rejected' then
      v_title := 'Meta refused a template: ' || v_name;
      v_body := coalesce(nullif(new.advice, ''), 'Open it to see why and change it.');
    elsif new.status in ('paused', 'disabled') then
      v_title := case new.status when 'paused' then 'Meta paused a template: ' else 'Meta switched off a template: ' end || v_name;
      v_body := 'Too many people did not like it or did not read it.';
    end if;
  elsif new.category = 'marketing' and old.category = 'utility' then
    v_title := 'Meta made this template a promotion: ' || v_name;
    v_body := 'It now costs the price of a promotion, and people who said no to promotions do not get it.';
  end if;
  if v_title is null then return null; end if;
  select id into v_channel from public.connected_channels
   where workspace_id = new.workspace_id and provider::text = 'whatsapp' and metadata ->> 'wabaId' = new.waba_id and status <> 'revoked'
   order by connected_at limit 1;
  if v_channel is null then return null; end if;
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  select new.workspace_id, a.user_id, 'whatsapp_template', v_title, left(v_body, 300), '/crm/whatsapp/templates?number=' || v_channel
    from public.notif_admins(new.workspace_id) a;
  return null;
exception when others then
  raise warning 'template news failed for %: %', new.id, sqlerrm;
  return null;
end $$;
drop trigger if exists whatsapp_template_news on public.whatsapp_templates;
create trigger whatsapp_template_news after update on public.whatsapp_templates
  for each row when (new.status is distinct from old.status or new.category is distinct from old.category)
  execute function public.whatsapp_template_news();

/* ------------------------------- keeping the copy -------------------------- */

/**
 * p_rows as Meta's list gives them. p_before: when that list was asked for; what
 * is not on it and has not changed since is gone at Meta. Null: only add.
 */
create or replace function public.whatsapp_templates_sync(p_workspace uuid, p_waba text, p_rows jsonb, p_before timestamptz default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  insert into public.whatsapp_templates as t
    (workspace_id, waba_id, meta_id, name, language, category, status, reason, quality, next_category, format, components)
  select p_workspace, p_waba, r ->> 'id', r ->> 'name', r ->> 'language', lower(coalesce(r ->> 'category', 'marketing')),
         case upper(coalesce(r ->> 'status', '')) when 'IN_APPEAL' then 'pending' when 'REINSTATED' then 'approved' when '' then 'pending' else lower(r ->> 'status') end,
         nullif(upper(coalesce(r ->> 'rejected_reason', 'NONE')), 'NONE'),
         nullif(lower(coalesce(r -> 'quality_score' ->> 'score', 'unknown')), 'unknown'),
         nullif(nullif(lower(coalesce(r ->> 'correct_category', '')), ''), lower(r ->> 'category')),
         case when upper(r ->> 'parameter_format') = 'NAMED' then 'named' else 'positional' end,
         coalesce(r -> 'components', '[]')
    from jsonb_array_elements(coalesce(p_rows, '[]')) r
   where coalesce(r ->> 'id', '') <> '' and coalesce(r ->> 'name', '') <> '' and coalesce(r ->> 'language', '') <> ''
  on conflict (workspace_id, waba_id, meta_id) do update set
    name = excluded.name, language = excluded.language, category = excluded.category, status = excluded.status,
    reason = excluded.reason, quality = excluded.quality, next_category = excluded.next_category, format = excluded.format,
    components = excluded.components,
    -- Meta's own words only come with its update, not with the list.
    advice = case when excluded.status = 'rejected' then t.advice end,
    updated_at = now()
  -- An answer from before the last change says nothing about it.
  where p_before is null or t.updated_at < p_before;
  get diagnostics v_n = row_count;
  if p_before is not null then
    delete from public.whatsapp_templates t
     where t.workspace_id = p_workspace and t.waba_id = p_waba and t.updated_at < p_before
       and not exists (select 1 from jsonb_array_elements(coalesce(p_rows, '[]')) r where r ->> 'id' = t.meta_id);
  end if;
  return v_n;
end $$;

/** One update from Meta: { id, status?, reason?, advice?, quality?, category?, next? }. */
create or replace function public.whatsapp_template_event(p_waba text, p_event jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  if p_event ->> 'status' in ('deleted', 'pending_deletion') then
    delete from public.whatsapp_templates where waba_id = p_waba and meta_id = p_event ->> 'id';
  else
    update public.whatsapp_templates set
      status = coalesce(p_event ->> 'status', status),
      reason = case when p_event ? 'status' then p_event ->> 'reason' else reason end,
      advice = case when p_event ? 'status' then p_event ->> 'advice' else advice end,
      quality = case when p_event ? 'quality' then p_event ->> 'quality' else quality end,
      category = coalesce(p_event ->> 'category', category),
      next_category = case when p_event ? 'next' then p_event ->> 'next' else next_category end,
      updated_at = now()
     where waba_id = p_waba and meta_id = p_event ->> 'id';
  end if;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

/* -------------------------------- the pages -------------------------------- */

-- What a message costs, in the account's currency or else in dollars.
create or replace function public.whatsapp_prices(p_channel public.connected_channels, p_to text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_market text := public.whatsapp_market(p_to);
  v_currency text := upper(coalesce(nullif(p_channel.metadata ->> 'waCurrency', ''), 'USD'));
begin
  if public.whatsapp_price(v_currency, v_market, 'utility', now()) is null then v_currency := 'USD'; end if;
  return jsonb_build_object('market', v_market, 'currency', v_currency,
    'marketing', public.whatsapp_price(v_currency, v_market, 'marketing', now()),
    'utility', public.whatsapp_price(v_currency, v_market, 'utility', now()));
end $$;

create or replace function public.whatsapp_templates_get(p_channel uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_ch public.connected_channels;
begin
  select * into v_ch from public.connected_channels where id = p_channel and provider::text = 'whatsapp' and status <> 'revoked';
  if v_ch.id is null or not public.can_use_channel(v_ch.id) or not public.crm_allowed(v_ch.workspace_id) then
    raise exception 'You do not have access to this number.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'id', v_ch.id, 'name', v_ch.display_name, 'phone', v_ch.handle, 'status', v_ch.status,
    'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'),
    'prices', public.whatsapp_prices(v_ch, regexp_replace(coalesce(v_ch.handle, ''), '\D', '', 'g')),
    'templates', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'category', t.category, 'status', t.status,
               'reason', t.reason, 'advice', t.advice, 'quality', t.quality, 'next', t.next_category, 'format', t.format,
               'components', t.components, 'file', t.file, 'createdAt', t.created_at) order by t.created_at desc, t.name, t.language)
        from public.whatsapp_templates t
       where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId'), '[]'));
end $$;

/** What can be sent in this chat now, and what it costs. */
create or replace function public.whatsapp_chat_templates(p_conversation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_conv public.conversations; v_ch public.connected_channels; v_to text;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null or not public.can_use_channel(v_conv.channel_id) or not public.crm_allowed(v_conv.workspace_id) then
    raise exception 'You do not have access to this chat.' using errcode = '42501';
  end if;
  select * into v_ch from public.connected_channels where id = v_conv.channel_id;
  select wa_id into v_to from public.whatsapp_ids where conversation_id = v_conv.id
   order by public.whatsapp_is_phone(wa_id) desc, seen_at desc limit 1;
  return jsonb_build_object(
    'channelId', v_ch.id, 'name', v_conv.participant_name,
    'open', coalesce(v_conv.last_in_at, '-infinity') > now() - interval '24 hours',
    'promo', case when exists (select 1 from public.promo_stops s where s.workspace_id = v_conv.workspace_id and s.customer_key = v_conv.customer_key) then 'no'
                  else (select k.promo from public.customer_cards k where k.channel_id = v_conv.channel_id and k.customer_key = v_conv.customer_key) end,
    'canManage', public.workspace_role(v_ch.workspace_id) in ('owner', 'admin'),
    'prices', public.whatsapp_prices(v_ch, coalesce(v_to, '')),
    'waiting', (select count(*) from public.whatsapp_templates t where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId' and t.status = 'pending'),
    'templates', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'category', t.category, 'status', t.status,
               'format', t.format, 'components', t.components, 'file', t.file) order by t.name, t.language)
        from public.whatsapp_templates t
       where t.workspace_id = v_ch.workspace_id and t.waba_id = v_ch.metadata ->> 'wabaId'
         and t.status = 'approved' and t.category in ('utility', 'marketing')), '[]'));
end $$;

/* --------------------------------- sending --------------------------------- */

-- Why this template may not go to this chat, or null.
create or replace function public.whatsapp_template_no(p_conv public.conversations, p_template public.whatsapp_templates)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_template.id is null then 'This template is gone. Pick another one.'
    when p_template.status <> 'approved' then 'Meta does not let this template go out right now. Pick another one.'
    when p_template.category = 'marketing' and exists (
      select 1 from public.promo_stops s where s.workspace_id = p_conv.workspace_id and s.customer_key = p_conv.customer_key)
      then 'This person does not want promotions, so this template was not sent.'
  end;
$$;

create or replace function public.whatsapp_template_of(p_conv public.conversations, p_template uuid)
returns public.whatsapp_templates language sql stable security definer set search_path = public as $$
  select t.* from public.whatsapp_templates t join public.connected_channels c on c.id = p_conv.channel_id
   where t.id = p_template and t.workspace_id = p_conv.workspace_id and t.waba_id = c.metadata ->> 'wabaId';
$$;

create or replace function public.whatsapp_queue_template(p_conversation uuid, p_template uuid, p_text text, p_values jsonb, p_extra jsonb, p_file jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_conv public.conversations; v_t public.whatsapp_templates; v_no text;
begin
  select * into v_conv from public.conversations where id = p_conversation and platform = 'whatsapp';
  if v_conv.id is null or coalesce(p_text, '') = '' or length(p_text) > 4096 or length(p_values::text) > 20000 then raise exception 'invalid_message'; end if;
  select * into v_t from public.whatsapp_template_of(v_conv, p_template);
  v_no := public.whatsapp_template_no(v_conv, v_t);
  if v_no is not null then raise exception '%', v_no using errcode = '22023'; end if;
  perform public.social_action_check(v_conv.workspace_id, v_conv.channel_id, 'social_dm', 'direct messages', 600, 5000);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('send_message', jsonb_strip_nulls(jsonb_build_object('channel_id', v_conv.channel_id, 'conversation_id', v_conv.id, 'text', p_text, 'file', p_file))
          || jsonb_build_object('template', jsonb_build_object('id', v_t.id, 'values', coalesce(p_values, '{}'), 'extra', coalesce(p_extra, '{}'))),
          now(), 'send_message:' || gen_random_uuid()::text);
end $$;

/** As whatsapp_send_start, but without the 24 hours. */
create or replace function public.whatsapp_template_start(p_conversation uuid, p_job bigint, p_template uuid, p_text text, p_extra jsonb default '{}', p_file jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_conv public.conversations;
  v_ch public.connected_channels;
  v_t public.whatsapp_templates;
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
  select * into v_t from public.whatsapp_template_of(v_conv, p_template);
  v_no := case when v_ch.status <> 'connected' then 'This number is not connected. Connect it again on the WhatsApp page.'
               else public.whatsapp_template_no(v_conv, v_t) end;
  insert into public.messages (conversation_id, direction, body, attachments, sent_at, status, error, extra)
  values (v_conv.id, 'out', p_text, case when p_file is null then '[]' else jsonb_build_array(p_file) end, now(),
          case when v_no is null then 'pending' else 'failed' end, v_no,
          coalesce(p_extra, '{}') || jsonb_build_object('job', p_job, 'template', p_template))
  returning id into v_id;
  if v_no is not null then return jsonb_build_object('message', v_id, 'refused', true); end if;
  return jsonb_build_object(
    'message', v_id,
    'template', jsonb_build_object('name', v_t.name, 'language', v_t.language, 'format', v_t.format, 'components', v_t.components),
    'phone', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1),
    'user', (select wa_id from public.whatsapp_ids where conversation_id = v_conv.id and not public.whatsapp_is_phone(wa_id) order by seen_at desc limit 1));
end $$;

/* ----------------- "stop" and "start" pressed inside WhatsApp --------------- */

/** p_value: stop or resume. A stop from before their last yes changes nothing. */
create or replace function public.whatsapp_promo_choice(p_phone text, p_ids text[], p_value text, p_at timestamptz default now())
returns integer language plpgsql security definer set search_path = public as $$
declare ch public.connected_channels; v_conv public.conversations; v_key text; v_n integer := 0;
begin
  for ch in select * from public.connected_channels where provider::text = 'whatsapp' and external_id = p_phone and status in ('connected', 'inactive') loop
    select c.* into v_conv from public.conversations c join public.whatsapp_ids i on i.conversation_id = c.id
     where i.channel_id = ch.id and i.wa_id = any(p_ids) limit 1;
    v_key := coalesce(v_conv.customer_key, (select i from unnest(p_ids) i where public.whatsapp_is_phone(i) limit 1), p_ids[1]);
    continue when coalesce(v_key, '') = '';
    if p_value = 'stop' then
      if v_conv.id is not null then
        insert into public.customer_cards (workspace_id, channel_id, customer_key) values (ch.workspace_id, ch.id, v_key)
        on conflict (channel_id, customer_key) do nothing;
      end if;
      perform public.promo_stop(ch.workspace_id, v_key, 'customer', coalesce(p_at, now()));
    elsif p_value = 'resume' then
      -- They may be asked again; it is not a new yes. What the team switched off stays off.
      delete from public.promo_stops where workspace_id = ch.workspace_id and customer_key = v_key and said_by = 'customer' and at <= coalesce(p_at, now());
      if found then
        update public.customer_cards set promo = null, promo_how = null, promo_at = null, promo_by = null
         where workspace_id = ch.workspace_id and customer_key = v_key and promo = 'no';
      end if;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- Also when they press a "stop" button under a template (press: promo_stop).
drop trigger if exists messages_promo_stop on public.messages;
create trigger messages_promo_stop after insert on public.messages
  for each row when (new.direction = 'in' and new.source is distinct from 'import'
                     and (public.is_stop_word(new.body) or new.extra ->> 'press' = 'promo_stop'))
  execute function public.messages_promo_stop();

-- As in p364, but a template's own file stays: other messages use it too.
create or replace function public.whatsapp_drop_files(p_channel uuid, p_attachments jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'whatsapp_media', jsonb_build_object('channel_id', p_channel, 'remove', jsonb_agg(a ->> 'path')), now(),
         'whatsapp_media:remove:' || md5(string_agg(a ->> 'path', ','))
    from jsonb_array_elements(coalesce(p_attachments, '[]')) a
   where coalesce(a ->> 'path', '') <> ''
     and not exists (select 1 from public.whatsapp_templates t where t.file ->> 'path' = a ->> 'path')
  having count(*) > 0
  on conflict (idempotency_key) do nothing;
$$;

-- As in p372, but a template is not a person answering: when the customer reacts
-- to one, automatic replies may help.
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
   where conversation_id = p_conversation and direction = 'out' and status <> 'failed' and not coalesce(extra ?| array['auto', 'template'], false)
     and sent_at > coalesce(v_chat.resumed_at, '-infinity'::timestamptz);
  if v_chat.stopped = 'person' and (v_human is null or v_human < v_chat.at) then return '{"state":"person"}'; end if;
  v_until := v_human + make_interval(hours => case when v_auto.config ->> 'quiet' ~ '^[0-9]{1,4}$'
    then greatest(1, least(8760, (v_auto.config ->> 'quiet')::int)) else 12 end);
  if v_until > now() then return jsonb_build_object('state', 'quiet', 'until', v_until); end if;
  return '{"state":"on"}';
end $$;

/* ------------------------- waiting for Meta's answer ---------------------- */

-- Meta decides within a day. Its update may not reach us, so look every hour
-- while something waits; the daily check of each number reads the list too.
create or replace function public.whatsapp_templates_upkeep()
returns void language sql security definer set search_path = public as $$
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'whatsapp_check', jsonb_build_object('channel_id', x.id, 'templates', true), now() + make_interval(secs => (random() * 300)::int),
         'whatsapp_check:templates:' || x.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24')
    from (select distinct on (t.workspace_id, t.waba_id) c.id
            from public.whatsapp_templates t
            join public.connected_channels c on c.workspace_id = t.workspace_id and c.metadata ->> 'wabaId' = t.waba_id
           where t.status = 'pending'
             and c.provider::text = 'whatsapp' and c.status = 'connected'
           order by t.workspace_id, t.waba_id, c.connected_at) x
  on conflict (idempotency_key) do nothing;
$$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('sosial-whatsapp-templates', '23 * * * *', 'select public.whatsapp_templates_upkeep()');
  end if;
end $$;

/* --------------------------------- grants ---------------------------------- */

revoke execute on function
  public.whatsapp_template_news(), public.whatsapp_templates_sync(uuid, text, jsonb, timestamptz), public.whatsapp_template_event(text, jsonb),
  public.whatsapp_prices(public.connected_channels, text), public.whatsapp_templates_get(uuid), public.whatsapp_chat_templates(uuid),
  public.whatsapp_template_no(public.conversations, public.whatsapp_templates), public.whatsapp_template_of(public.conversations, uuid),
  public.whatsapp_queue_template(uuid, uuid, text, jsonb, jsonb, jsonb), public.whatsapp_template_start(uuid, bigint, uuid, text, jsonb, jsonb),
  public.whatsapp_promo_choice(text, text[], text, timestamptz), public.whatsapp_drop_files(uuid, jsonb), public.whatsapp_template_title(text),
  public.whatsapp_templates_upkeep()
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_templates_sync(uuid, text, jsonb, timestamptz), public.whatsapp_template_event(text, jsonb),
  public.whatsapp_queue_template(uuid, uuid, text, jsonb, jsonb, jsonb), public.whatsapp_template_start(uuid, bigint, uuid, text, jsonb, jsonb),
  public.whatsapp_promo_choice(text, text[], text, timestamptz), public.whatsapp_drop_files(uuid, jsonb)
  to service_role;
grant execute on function public.whatsapp_templates_get(uuid), public.whatsapp_chat_templates(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
