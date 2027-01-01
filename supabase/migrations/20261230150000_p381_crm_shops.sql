-- p381: a WooCommerce shop in the CRM.
--
-- The owner approves Sosial on their own shop. Every paid order becomes a
-- sale and its buyer a customer; an order that is not paid yet becomes an
-- open sale and its buyer Interested. The worker (sync_crm_shop) asks the shop
-- for what changed: right after the shop says something did, and about once an
-- hour anyway, because WooCommerce never repeats a message that got lost.
--
-- What a buyer typed fills in what we do not know yet, as with the link page
-- (p380). Buying is not agreeing to promotions: that stays empty.
--
-- Safe to run twice. Apply before the web app and the worker of the same
-- release; the ones from before keep working.

create or replace function pg_temp.patch(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $fn$
declare v text := pg_get_functiondef(p_fn);
begin
  if strpos(v, p_to) > 0 then return; end if;
  if strpos(v, p_from) = 0 then raise exception 'p381: % is not as expected: %', p_fn, p_from; end if;
  execute replace(v, p_from, p_to);
end $fn$;

/* --------------------------------- tables --------------------------------- */

create table if not exists public.crm_shops (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'woocommerce' check (kind in ('woocommerce')),
  -- https://shop.com or https://shop.com/store, without a slash at the end.
  url text not null check (url ~ '^https://[^\s/]+(/[^\s?#]*[^\s?#/])?$' and char_length(url) <= 300),
  name text not null check (char_length(name) between 1 and 80),
  -- Off keeps the orders, so that connecting again does not count them twice.
  active boolean not null default true,
  -- {"key", "secret", "hook"} in the Vault: the shop's keys, and what it signs its messages with.
  secret_id uuid,
  -- 'key' (refused), 'down' (no answer), 'odd' (answered something else); null when the last time worked.
  error text check (error in ('key', 'down', 'odd')),
  -- Orders made before this are not read.
  since timestamptz not null default now() - interval '12 months',
  -- Every order the shop changed before this is in.
  cursor_at timestamptz,
  hooks_at timestamptz,
  tried_at timestamptz,
  -- The last time everything was in. Null: older orders are still coming.
  synced_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, url)
);
create table if not exists public.crm_shop_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.crm_shops(id) on delete cascade,
  -- The shop's own id of the order. No buyer in here: that is on their card.
  remote_id text not null,
  state text not null check (state in ('open', 'paid', 'refunded', 'cancelled', 'gone')),
  status text not null default '',
  ordered_at timestamptz not null,
  modified_at timestamptz not null,
  unique (shop_id, remote_id)
);
-- An approval that is on its way: the owner is on their shop's page.
create table if not exists public.crm_shop_connects (
  ref_hash text primary key check (char_length(ref_hash) = 64),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  url text not null,
  name text not null,
  secret_id uuid,
  created_at timestamptz not null default now()
);
alter table public.crm_shops enable row level security;
alter table public.crm_shop_orders enable row level security;
alter table public.crm_shop_connects enable row level security;
revoke all on public.crm_shops, public.crm_shop_orders, public.crm_shop_connects from public, anon, authenticated;
grant all on public.crm_shops, public.crm_shop_orders, public.crm_shop_connects to service_role;

-- The keys go with the row, also when a whole team is deleted.
create or replace function public.crm_shop_drop_secret()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.secret_id is not null then perform public.vault_delete_secret(old.secret_id); end if;
  return null;
exception when others then
  return null;
end $$;
revoke all on function public.crm_shop_drop_secret() from public, anon, authenticated;
drop trigger if exists crm_shops_secret on public.crm_shops;
create trigger crm_shops_secret after delete on public.crm_shops for each row execute function public.crm_shop_drop_secret();
drop trigger if exists crm_shop_connects_secret on public.crm_shop_connects;
create trigger crm_shop_connects_secret after delete on public.crm_shop_connects for each row execute function public.crm_shop_drop_secret();

-- The sale of an order. Number and address stay when the shop is gone; a sale
-- with an order_ref is the shop's, and people do not change it here.
alter table public.deals add column if not exists shop_order uuid references public.crm_shop_orders(id) on delete set null;
alter table public.deals add column if not exists order_ref text;
alter table public.deals add column if not exists order_url text;
create unique index if not exists deals_shop_order on public.deals (shop_order) where shop_order is not null;

alter table public.customer_cards add column if not exists shop_at timestamptz;
-- The shop we met them in.
alter table public.customer_cards add column if not exists source_name text;
alter table public.customer_cards drop constraint if exists customer_cards_link_check;
alter table public.customer_cards add constraint customer_cards_link_check
  check (char_length(email) <= 320 and phone ~ '^[1-9][0-9]{7,14}$' and source in ('link', 'shop') and char_length(source_name) <= 80);

/* --------------------------------- people --------------------------------- */

-- As p380, and now also for a shop.
drop function if exists public.crm_link_person(uuid, text, text, text, timestamptz);
create or replace function public.crm_link_person(p_workspace uuid, p_phone text, p_email text, p_name text, p_at timestamptz, p_source text default 'link', p_source_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_name text := nullif(btrim(left(btrim(regexp_replace(coalesce(p_name, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), 80)), '');
  v_link timestamptz := case when p_source = 'link' then p_at end;
  v_shop timestamptz := case when p_source = 'shop' then p_at end;
begin
  -- Two answers at the same moment must not make two cards.
  perform pg_advisory_xact_lock(hashtextextended('crm_link:' || p_workspace::text, 0));
  if p_phone is not null then
    select k.id into v_id from public.customer_cards k left join public.connected_channels h on h.id = k.channel_id
     where k.workspace_id = p_workspace
       and ((k.channel_id is null and k.phone = p_phone) or (k.customer_key = p_phone and h.provider::text = 'whatsapp'))
     order by k.updated_at desc limit 1;
  end if;
  -- A number that writes to us already is a person of its own, whatever email was typed.
  if v_id is null and p_email is not null and not exists (
    select 1 from public.conversations c where c.workspace_id = p_workspace and c.platform::text = 'whatsapp' and c.customer_key = p_phone) then
    select k.id into v_id from public.customer_cards k
     where k.workspace_id = p_workspace and k.email = p_email order by k.channel_id is null, k.updated_at desc limit 1;
  end if;
  if v_id is null then
    if (select count(*) from public.customer_cards where workspace_id = p_workspace) >= 50000 then return null; end if;
    insert into public.customer_cards (workspace_id, customer_key, name, email, phone, link_at, shop_at, source, source_name, created_at)
    values (p_workspace, p_source || ':' || gen_random_uuid(), v_name, p_email, p_phone, v_link, v_shop, p_source, left(p_source_name, 80), least(p_at, now())) returning id into v_id;
  else
    update public.customer_cards k set
      name = coalesce(k.name, v_name), email = coalesce(k.email, p_email),
      phone = coalesce(k.phone, case when k.channel_id is null then p_phone end),
      link_at = greatest(k.link_at, v_link), shop_at = greatest(k.shop_at, v_shop), updated_at = now()
     where k.id = v_id;
  end if;
  return public.crm_link_place(v_id);
end $$;
revoke all on function public.crm_link_person(uuid, text, text, text, timestamptz, text, text) from public, anon, authenticated;

select pg_temp.patch('public.merge_cards(uuid, uuid)', $$link_at = greatest(t.link_at, f.link_at),$$, $$link_at = greatest(t.link_at, f.link_at), shop_at = greatest(t.shop_at, f.shop_at),
    source_name = case when t.source is null and f.created_at < t.created_at then f.source_name else t.source_name end,$$);

/* --------------------------------- orders --------------------------------- */

/** One order as the shop has it now. An older state than the one we have is left out. */
create or replace function public.crm_shop_order(s public.crm_shops, o jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  x public.crm_shop_orders;
  d public.deals;
  v_state text := o ->> 'state';
  v_was text;
  v_made timestamptz := (o ->> 'created')::timestamptz;
  v_modified timestamptz := (o ->> 'modified')::timestamptz;
  v_total numeric := greatest(round((o ->> 'total')::numeric, 2), 0);
  v_back numeric := greatest(round(coalesce(o ->> 'refunded', '0')::numeric, 2), 0);
  v_money text := lower(o ->> 'currency');
  v_currency text;
  v_kind text;
  v_stage uuid;
  v_card uuid;
  v_at timestamptz;
  v_email text := lower(btrim(coalesce(o ->> 'email', '')));
  v_moved boolean := false;
begin
  select * into x from public.crm_shop_orders where shop_id = s.id and remote_id = o ->> 'id' for update;
  if x.modified_at > v_modified then return; end if;
  v_was := x.state;
  -- A status another plugin made, and not paid as far as the shop knows: nothing changed for us.
  if v_state = 'unknown' then v_state := coalesce(v_was, 'open'); end if;
  if v_state = 'paid' and v_total > 0 and v_back >= v_total then v_state := 'refunded'; end if;
  -- Nobody waits for an order that was over before we saw it, or that was left a month ago.
  if v_was is null and (v_state not in ('paid', 'open') or (v_state = 'open' and v_made < now() - interval '30 days')) then return; end if;

  select currency into v_currency from public.crm_settings where workspace_id = s.workspace_id;
  v_kind := case v_state when 'paid' then 'won' when 'open' then 'open' else 'lost' end;
  -- An open order waits in the last step before Converted.
  select id into v_stage from public.deal_stages where workspace_id = s.workspace_id and kind = v_kind order by position desc, id limit 1;
  if v_currency is null or v_stage is null then raise exception 'the CRM of this team was never opened'; end if;

  insert into public.crm_shop_orders (shop_id, remote_id, state, status, ordered_at, modified_at)
  values (s.id, o ->> 'id', v_state, left(coalesce(o ->> 'status', ''), 40), v_made, v_modified)
  on conflict (shop_id, remote_id) do update set state = excluded.state, status = excluded.status, modified_at = excluded.modified_at
  returning * into x;
  select * into d from public.deals where shop_order = x.id;
  if v_state = 'gone' then
    delete from public.deals where id = d.id;
    return;
  end if;

  if v_state = 'paid' then v_total := v_total - v_back; end if;
  v_at := case when v_state = 'open' then v_made when v_state = 'paid' then coalesce((o ->> 'paid')::timestamptz, v_made) else v_modified end;
  if d.id is not null then
    update public.deals set
      title = coalesce(nullif(left(btrim(o ->> 'title'), 120), ''), title), amount = v_total, currency = v_money,
      value = case when v_money = v_currency then v_total else 0 end, updated_at = now(),
      stage_at = case when stage_id = v_stage then stage_at else v_at end,
      closed_at = case when v_kind = 'open' then null when stage_id = v_stage then closed_at else v_at end, stage_id = v_stage
     where id = d.id;
    v_card := d.card_id;
  elsif v_was is null or v_was = 'gone' then
    v_email := case when v_email ~ '^[^\s@]{1,64}@[^\s@]{1,250}\.[^\s@]{2,}$' and char_length(v_email) <= 320 then v_email end;
    if v_email is not null or public.crm_phone(o ->> 'phone', upper(o ->> 'country')) is not null then
      v_card := public.crm_link_person(s.workspace_id, public.crm_phone(o ->> 'phone', upper(o ->> 'country')), v_email, o ->> 'name', v_made, 'shop', s.name);
    end if;
    insert into public.deals (workspace_id, stage_id, card_id, title, value, amount, currency, shop_order, order_ref, order_url, stage_at, closed_at, created_at)
    values (s.workspace_id, v_stage, v_card, coalesce(nullif(left(btrim(o ->> 'title'), 120), ''), 'Shop order'),
            case when v_money = v_currency then v_total else 0 end, v_total, v_money, x.id, left(o ->> 'number', 40), left(o ->> 'link', 500),
            v_at, case when v_kind <> 'open' then v_at end, v_made);
  end if;

  if v_card is null or v_state = v_was then return; end if;
  if v_state = 'paid' then
    update public.customer_cards set stage = 'customer', updated_at = now() where id = v_card and stage <> 'customer';
    v_moved := found;
  elsif v_state = 'open' then
    -- Never back: whoever bought stays a customer, and a "no" from after this order stays a "no".
    update public.customer_cards set stage = 'interested', updated_at = now()
     where id = v_card and (stage in ('new', 'contacted') or (stage = 'closed' and stage_at < v_made));
    v_moved := found;
  end if;
  -- An order of last spring did not make them a customer today.
  if v_moved then update public.customer_cards set stage_at = v_at where id = v_card; end if;
end $$;
revoke all on function public.crm_shop_order(public.crm_shops, jsonb) from public, anon, authenticated;

/** A page of orders. p_cursor: the shop has no older change that is not in. */
create or replace function public.crm_shop_save(p_shop uuid, p_orders jsonb, p_cursor timestamptz)
returns integer language plpgsql security definer set search_path = public as $$
declare
  s public.crm_shops;
  o jsonb;
  v_bad integer := 0;
begin
  select * into s from public.crm_shops where id = p_shop;
  if s.id is null or not s.active then return 0; end if;
  -- One page at a time: two runs of the same shop would wait for each other's buyers.
  perform pg_advisory_xact_lock(hashtextextended('crm_shop:' || p_shop::text, 0));
  for o in select e from jsonb_array_elements(p_orders) e loop
    begin
      perform public.crm_shop_order(s, o);
    exception when others then
      -- One odd order must not hold back the others.
      v_bad := v_bad + 1;
      raise warning 'crm shop % order %: %', p_shop, o ->> 'id', sqlerrm;
    end;
  end loop;
  update public.crm_shops set cursor_at = greatest(cursor_at, p_cursor) where id = p_shop;
  return v_bad;
end $$;

/* -------------------------------- connecting ------------------------------ */

create or replace function public.crm_shop_manager(p_workspace uuid, p_user uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.crm_allowed(p_workspace) then
    raise exception 'The CRM is part of the Ultimate plan.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.workspace_members m where m.workspace_id = p_workspace and m.user_id = p_user
                  and m.status = 'active' and m.role in ('owner', 'admin')) then
    raise exception 'Only owners and admins of your team can connect a shop.' using errcode = '42501';
  end if;
end $$;

create or replace function public.crm_shop_room(p_workspace uuid, p_url text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if (select count(*) from public.crm_shops where workspace_id = p_workspace and active and url <> p_url) >= 5 then
    raise exception 'You can connect up to 5 shops.' using errcode = '22023';
  end if;
end $$;

/** Before the owner goes to their shop. */
create or replace function public.crm_shop_start(p_workspace uuid, p_user uuid, p_url text, p_name text, p_ref_hash text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.crm_shop_manager(p_workspace, p_user);
  perform public.crm_shop_room(p_workspace, p_url);
  delete from public.crm_shop_connects where created_at < now() - interval '30 minutes' or (workspace_id = p_workspace and user_id = p_user);
  insert into public.crm_shop_connects (ref_hash, workspace_id, user_id, url, name)
  values (p_ref_hash, p_workspace, p_user, p_url, coalesce(nullif(left(btrim(p_name), 80), ''), left(regexp_replace(p_url, '^https://', ''), 80)));
end $$;

/** The shop hands over its keys, once. False: nobody asked for them, or too late. */
create or replace function public.crm_shop_keys(p_ref_hash text, p_keys text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v public.crm_shop_connects;
begin
  select * into v from public.crm_shop_connects where ref_hash = p_ref_hash and created_at > now() - interval '30 minutes' for update;
  if v.ref_hash is null or v.secret_id is not null then return false; end if;
  update public.crm_shop_connects set secret_id = public.vault_create_secret(p_keys, 'crm_shop_connect_' || gen_random_uuid(), 'Shop keys on their way')
   where ref_hash = p_ref_hash;
  return true;
end $$;

/** Back from the shop. Only who started may finish: anyone else's approval is thrown away. */
create or replace function public.crm_shop_waiting(p_ref_hash text, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.crm_shop_connects;
begin
  select * into v from public.crm_shop_connects where ref_hash = p_ref_hash and created_at > now() - interval '30 minutes';
  if v.ref_hash is null then return null; end if;
  if v.user_id <> p_user then
    delete from public.crm_shop_connects where ref_hash = p_ref_hash;
    return null;
  end if;
  return jsonb_build_object('workspace', v.workspace_id, 'url', v.url, 'name', v.name, 'keys', case when v.secret_id is not null then public.vault_read_secret(v.secret_id) end);
end $$;

/** Keys that were tried and work. */
create or replace function public.crm_shop_connect(p_workspace uuid, p_user uuid, p_url text, p_name text, p_keys text, p_ref_hash text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v public.crm_shops;
  v_name text := coalesce(nullif(left(btrim(p_name), 80), ''), left(regexp_replace(p_url, '^https://', ''), 80));
begin
  perform public.crm_shop_manager(p_workspace, p_user);
  perform pg_advisory_xact_lock(hashtextextended('crm_shops:' || p_workspace::text, 0));
  perform public.crm_shop_room(p_workspace, p_url);
  select * into v from public.crm_shops where workspace_id = p_workspace and url = p_url for update;
  if v.id is null then
    insert into public.crm_shops (workspace_id, url, name, created_by) values (p_workspace, p_url, v_name, p_user) returning * into v;
  end if;
  if v.secret_id is null then
    v.secret_id := public.vault_create_secret(p_keys, 'crm_shop_' || v.id || '_' || gen_random_uuid(), 'Keys of a shop in the CRM');
  else
    perform public.vault_update_secret(v.secret_id, p_keys);
  end if;
  update public.crm_shops set name = v_name, active = true, secret_id = v.secret_id, error = null, hooks_at = null, tried_at = null where id = v.id;
  delete from public.crm_shop_connects where ref_hash = p_ref_hash;
  perform public.crm_shop_poke(v.id, 0);
  return v.id;
end $$;

/** Disconnect. The worker takes our messages out of the shop and then forgets the keys. */
create or replace function public.crm_shop_off(p_workspace uuid, p_user uuid, p_shop uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.workspace_members m where m.workspace_id = p_workspace and m.user_id = p_user
                  and m.status = 'active' and m.role in ('owner', 'admin')) then
    raise exception 'Only owners and admins of your team can disconnect a shop.' using errcode = '42501';
  end if;
  update public.crm_shops set active = false, error = null where id = p_shop and workspace_id = p_workspace and active;
  if found then perform public.crm_shop_poke(p_shop, 0); end if;
end $$;

/* ------------------------------- the worker ------------------------------- */

/** Look at this shop soon. Many messages at once are one look. */
create or replace function public.crm_shop_poke(p_shop uuid, p_seconds integer default 3)
returns void language sql security definer set search_path = public as $$
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'sync_crm_shop', jsonb_build_object('shop_id', p_shop), now() + make_interval(secs => p_seconds), 'sync_crm_shop:' || gen_random_uuid()
   where not exists (select 1 from public.job_queue j where j.kind = 'sync_crm_shop' and j.status = 'queued' and j.payload ->> 'shop_id' = p_shop::text);
$$;

/** What the shop signs its messages with. Null: not connected. */
create or replace function public.crm_shop_hook(p_shop uuid)
returns text language sql stable security definer set search_path = public as $$
  select public.vault_read_secret(s.secret_id)::jsonb ->> 'hook' from public.crm_shops s where s.id = p_shop and s.active and s.secret_id is not null;
$$;

create or replace function public.crm_shop_bundle(p_shop uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s public.crm_shops;
begin
  update public.crm_shops set tried_at = now() where id = p_shop and secret_id is not null returning * into s;
  if s.id is null then return null; end if;
  return jsonb_build_object('url', s.url, 'active', s.active, 'open', public.crm_allowed(s.workspace_id), 'keys', public.vault_read_secret(s.secret_id)::jsonb,
    'since', s.since, 'cursor', s.cursor_at, 'hooks', s.hooks_at is not null, 'synced', s.synced_at);
end $$;

/** How a look went. p_full: everything is in now. */
create or replace function public.crm_shop_done(p_shop uuid, p_error text, p_full boolean, p_hooks boolean)
returns void language sql security definer set search_path = public as $$
  update public.crm_shops set error = p_error,
    synced_at = case when p_error is null and p_full then now() else synced_at end,
    hooks_at = case when p_hooks then coalesce(hooks_at, now()) else hooks_at end
   where id = p_shop;
$$;

create or replace function public.crm_shop_forget(p_shop uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  -- Connected again meanwhile: those keys are new.
  select secret_id into v from public.crm_shops where id = p_shop and not active for update;
  if v is null then return; end if;
  update public.crm_shops set secret_id = null, hooks_at = null where id = p_shop;
  perform public.vault_delete_secret(v);
end $$;

-- About hourly, each shop at its own moment. One that refused our keys: once a day.
create or replace function public.enqueue_crm_shops()
returns void language sql security definer set search_path = public as $$
  delete from public.crm_shop_connects where created_at < now() - interval '30 minutes';
  select public.crm_shop_poke(s.id, floor(random() * 600)::integer) from public.crm_shops s
   where s.active and s.secret_id is not null and public.crm_allowed(s.workspace_id)
     and coalesce(s.tried_at, '-infinity') < now() - case when s.error = 'key' then interval '23 hours' else interval '50 minutes' end;
$$;

do $$
declare f text;
begin
  foreach f in array array['crm_shop_save(uuid, jsonb, timestamptz)', 'crm_shop_manager(uuid, uuid)', 'crm_shop_room(uuid, text)',
    'crm_shop_start(uuid, uuid, text, text, text)', 'crm_shop_keys(text, text)', 'crm_shop_waiting(text, uuid)',
    'crm_shop_connect(uuid, uuid, text, text, text, text)', 'crm_shop_off(uuid, uuid, uuid)', 'crm_shop_poke(uuid, integer)',
    'crm_shop_hook(uuid)', 'crm_shop_bundle(uuid)', 'crm_shop_done(uuid, text, boolean, boolean)', 'crm_shop_forget(uuid)', 'enqueue_crm_shops()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- p376's list plus sync_crm_shop.
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind in (
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars', 'send_push',
  'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment', 'meta_subscribe', 'moderate_comment',
  'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts', 'delete_channel_post', 'send_private_reply', 'start_conversation',
  'sync_mentions', 'zap_daily', 'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post', 'sync_shop_orders',
  'cleanup_files', 'whatsapp_media', 'whatsapp_check', 'whatsapp_campaign', 'sync_crm_shop')) not valid;
select pg_temp.patch('public.claim_job(text)', $$'sync_shop_orders',$$, $$'sync_shop_orders', 'sync_crm_shop',$$);

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('sosial-crm-shops', '*/15 * * * *', 'select public.enqueue_crm_shops()');
  end if;
end $$;

/* -------------------------------- the screens ------------------------------ */

/** The Apps page. */
create or replace function public.crm_apps(p_workspace uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.crm_check(p_workspace);
  return jsonb_build_object(
    'can_manage', public.workspace_role(p_workspace) in ('owner', 'admin'),
    'shops', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'url', s.url, 'error', s.error, 'synced_at', s.synced_at,
               'orders', (select count(*) from public.crm_shop_orders o where o.shop_id = s.id and o.state <> 'gone'),
               'last_at', (select max(o.ordered_at) from public.crm_shop_orders o where o.shop_id = s.id and o.state <> 'gone')) order by s.created_at, s.id)
        from public.crm_shops s where s.workspace_id = p_workspace and s.active), '[]'));
end $$;
revoke all on function public.crm_apps(uuid) from public, anon;
grant execute on function public.crm_apps(uuid) to authenticated, service_role;

select pg_temp.patch('public.crm_currency_changed()', $$and order_id is not null and amount$$, $$and (order_id is not null or order_ref is not null) and amount$$);
select pg_temp.patch('public.crm_matches(uuid, jsonb, text)', $$where h.id = k.channel_id), 'link') as platform$$, $$where h.id = k.channel_id), case when k.source = 'shop' then 'shop' else 'link' end) as platform$$);
select pg_temp.patch('public.crm_matches(uuid, jsonb, text)', $$k.phone as own_phone, k.link_at$$, $$k.phone as own_phone, k.link_at, k.shop_at$$);
select pg_temp.patch('public.crm_matches(uuid, jsonb, text)', $$when 'never' then n.id is null and n.link_at is null$$, $$when 'never' then n.id is null and n.link_at is null and n.shop_at is null
           when 'shop' then n.shop_at is not null$$);
select pg_temp.patch('public.save_crm_group(uuid, uuid, text, jsonb)', $$'never', 'link')$$, $$'never', 'link', 'shop')$$);
select pg_temp.patch('public.crm_people_board(uuid, jsonb, text, text, integer, integer)', $$greatest(h.last_message_at, k.link_at) as last_at$$, $$greatest(h.last_message_at, k.link_at, k.shop_at) as last_at$$);
select pg_temp.patch('public.crm_people_board(uuid, jsonb, text, text, integer, integer)', $$where d.card_id = r.card_id and d.order_id is not null) x$$, $$where d.card_id = r.card_id and d.order_id is not null
              union all
              select case s.kind when 'won' then 'order' when 'open' then 'unpaid' else 'cancelled' end, d.title, d.created_at
                from public.deals d join public.deal_stages s on s.id = d.stage_id where d.card_id = r.card_id and d.order_ref is not null) x$$);
select pg_temp.patch('public.crm_buyers(uuid, text, text, text, text, integer, integer)', $$m.mixed, k.source,$$, $$m.mixed, k.source, k.source_name,$$);
select pg_temp.patch('public.crm_buyers(uuid, text, text, text, text, integer, integer)', $$h.last_in_at, k.link_at) <$$, $$h.last_in_at, k.link_at, k.shop_at) <$$);

drop function if exists public.deal_board(uuid, timestamptz);
create or replace function public.deal_board(p_workspace uuid, p_since timestamptz default (now() - interval '31 days'))
returns table (id uuid, stage_id uuid, title text, value numeric, assigned_to uuid, created_by uuid, stage_at timestamptz, closed_at timestamptz, created_at timestamptz, card_id uuid,
  conversation_id uuid, channel_id uuid, platform text, person_name text, person_avatar text, heat smallint, amount numeric, currency text, order_id uuid, order_ref text)
language sql stable set search_path = public as $$
  select d.id, d.stage_id, d.title, d.value, d.assigned_to, d.created_by,
         d.stage_at, d.closed_at, d.created_at, d.card_id,
         c.id, k.channel_id, coalesce(c.platform::text, h.provider::text, case when k.source = 'shop' then 'shop' when k.id is not null then 'link' end),
         coalesce(c.participant_name, k.name, case when k.customer_key ~ '^[0-9]{5,20}$' and h.provider::text = 'whatsapp' then '+' || k.customer_key end, k.email, '+' || k.phone),
         c.participant_avatar, k.heat, d.amount, d.currency, d.order_id, d.order_ref
    from public.deals d
    left join public.customer_cards k on k.id = d.card_id
    left join public.connected_channels h on h.id = k.channel_id
    left join lateral (
      select cv.id, cv.platform, cv.participant_name, cv.participant_avatar
        from public.conversations cv
       where cv.channel_id = k.channel_id and cv.customer_key = k.customer_key
       order by cv.last_message_at desc nulls last limit 1) c on true
   where d.workspace_id = p_workspace
     and (d.closed_at is null or d.closed_at >= p_since)
   order by d.stage_at desc, d.id
   limit 1000;
$$;
revoke all on function public.deal_board(uuid, timestamptz) from public, anon;
grant execute on function public.deal_board(uuid, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';
