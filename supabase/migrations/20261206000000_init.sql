-- Sosial database schema: everything the app needs, in one migration.
-- Built from the hosted service's schema (structure only, no user data).
-- Apply with selfhost/setup.sh, or psql against a fresh Supabase project.
-- Supabase provides the auth, storage, realtime and vault schemas.

-- Extensions (Supabase ships them; this switches them on).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists supabase_vault;

-- Supabase's storage service creates the storage tables when it first starts.
-- Stop early with a clear message if this runs before that.
do $check$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise exception 'Supabase Storage is not set up yet (storage.buckets is missing). Start the whole Supabase stack, including the storage service, then run setup again.';
  end if;
end
$check$;
--
-- PostgreSQL database dump
--


-- Dumped from database version 17.6
-- Dumped by pg_dump version 17.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;
--
-- Name: private; Type: SCHEMA; Schema: -
--

CREATE SCHEMA IF NOT EXISTS private;


--
-- Name: public; Type: SCHEMA; Schema: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: member_status; Type: TYPE; Schema: public
--

CREATE TYPE public.member_status AS ENUM (
    'invited',
    'active',
    'removed'
);


--
-- Name: provider_key; Type: TYPE; Schema: public
--

CREATE TYPE public.provider_key AS ENUM (
    'facebook',
    'instagram',
    'threads',
    'tiktok',
    'x',
    'bluesky',
    'linkedin',
    'mastodon',
    'pinterest',
    'youtube',
    'telegram',
    'discord',
    'wordpress',
    'devto',
    'hashnode',
    'ghost',
    'vk',
    'reddit',
    'gmb'
);


--
-- Name: team_role; Type: TYPE; Schema: public
--

CREATE TYPE public.team_role AS ENUM (
    'owner',
    'admin',
    'member'
);


--
-- Name: accept_invite(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.accept_invite(p_token uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_inv invites%rowtype;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_member_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.';
  end if;
  select * into v_inv from invites where token = p_token;
  if not found then
    raise exception 'Invite not found.';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'Invite already accepted.';
  end if;
  if v_inv.expires_at < now() then
    raise exception 'Invite expired.';
  end if;
  if lower(v_inv.email) != v_email or v_email = '' then
    raise exception 'This invite was sent to a different email address.';
  end if;
  insert into workspace_members (workspace_id, user_id, email, role, status, all_channels)
  values (v_inv.workspace_id, auth.uid(), v_inv.email, v_inv.role, 'active', v_inv.all_channels)
  on conflict (workspace_id, email) do update set
    user_id = excluded.user_id,
    role = excluded.role,
    status = 'active',
    all_channels = excluded.all_channels
  returning id into v_member_id;
  -- Replace grants to match the invite exactly (a re-invited member should not
  -- keep stale access); providers are ignored when the invite grants all.
  delete from member_channel_grants where member_id = v_member_id;
  if not v_inv.all_channels and coalesce(cardinality(v_inv.providers), 0) > 0 then
    insert into member_channel_grants (member_id, provider)
    select v_member_id, unnest(v_inv.providers)
    on conflict do nothing;
  end if;
  update invites set accepted_at = now() where id = v_inv.id;
  return v_inv.workspace_id;
end $$;


--
-- Name: ai_consume_credits(uuid, uuid, text, integer, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.ai_consume_credits(p_workspace_id uuid, p_user_id uuid, p_action text, p_credits integer, p_request_id text, p_model text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_limit integer;
  v_used integer;
  v_id uuid;
  v_status text;
begin
  if p_credits is null or p_credits <= 0 then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Invalid credit amount.');
  end if;
  if p_request_id is null or p_request_id = '' then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Missing request id.');
  end if;

  -- p205: self-hosted installs pay for their own AI, so no monthly limit.
  if public.is_self_hosted() then
    v_limit := null;
  else
    select ai_credits into v_limit
      from public.plan_limits where plan = public.workspace_plan(p_workspace_id);
  end if;

  -- Idempotency: claim the request id first.
  insert into public.ai_usage_events
    (workspace_id, user_id, action, credits, model, request_id, month, status)
  values
    (p_workspace_id, p_user_id, p_action, p_credits, p_model, p_request_id, v_month, 'ok')
  on conflict (request_id) do nothing
  returning id into v_id;

  if v_id is null then
    -- Duplicate request, replay the prior outcome, never charge again.
    select status into v_status from public.ai_usage_events where request_id = p_request_id;
    select ai_credits into v_used from public.usage_counters
      where workspace_id = p_workspace_id and month = v_month;
    return jsonb_build_object(
      'ok', v_status = 'ok',
      'idempotent', true,
      'used', coalesce(v_used, 0),
      'limit', v_limit,
      'remaining', case when v_limit is null then null else greatest(0, v_limit - coalesce(v_used, 0)) end
    );
  end if;

  select ai_credits into v_used from public.usage_counters
    where workspace_id = p_workspace_id and month = v_month;
  v_used := coalesce(v_used, 0);

  if v_limit is not null and v_used + p_credits > v_limit then
    update public.ai_usage_events set status = 'rejected' where id = v_id;
    return jsonb_build_object(
      'ok', false, 'status', 402, 'used', v_used, 'limit', v_limit,
      'remaining', greatest(0, v_limit - v_used),
      'message', case
        when v_limit = 0 then 'AI is available on paid plans, upgrade to unlock it.'
        when v_limit - v_used <= 0 then 'You have used all ' || v_limit || ' AI credits this month. They reset on the 1st, or upgrade for more.'
        else 'That needs ' || p_credits || ' credits but only ' || greatest(0, v_limit - v_used) || ' remain this month.'
      end
    );
  end if;

  -- Atomic, concurrency-safe charge (guard re-checked in the upsert).
  insert into public.usage_counters (workspace_id, month, ai_credits)
  values (p_workspace_id, v_month, p_credits)
  on conflict (workspace_id, month)
  do update set ai_credits = public.usage_counters.ai_credits + p_credits, updated_at = now()
    where (v_limit is null or public.usage_counters.ai_credits + p_credits <= v_limit)
  returning ai_credits into v_used;

  if v_used is null then
    -- Lost a concurrency race against the limit.
    update public.ai_usage_events set status = 'rejected' where id = v_id;
    select ai_credits into v_used from public.usage_counters
      where workspace_id = p_workspace_id and month = v_month;
    return jsonb_build_object(
      'ok', false, 'status', 402, 'used', coalesce(v_used, 0), 'limit', v_limit,
      'remaining', case when v_limit is null then null else greatest(0, v_limit - coalesce(v_used, 0)) end,
      'message', 'You are out of AI credits for this month. They reset on the 1st, or upgrade for more.'
    );
  end if;

  return jsonb_build_object(
    'ok', true, 'used', v_used, 'limit', v_limit,
    'remaining', case when v_limit is null then null else greatest(0, v_limit - v_used) end
  );
end;
$$;


--
-- Name: ai_provider_for_workspace(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.ai_provider_for_workspace(p_workspace_id uuid) RETURNS TABLE(provider text, model text, base_url text, api_key text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'vault'
    AS $$
  select p.provider, p.model, p.base_url, s.decrypted_secret
    from workspace_ai_providers p
    left join vault.decrypted_secrets s on s.id = p.key_secret_id
   where p.workspace_id = p_workspace_id
     and p.enabled
   limit 1
$$;


--
-- Name: ai_refund_credits(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.ai_refund_credits(p_request_id text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v record;
begin
  select id, workspace_id, month, credits, status
    into v
    from public.ai_usage_events
    where request_id = p_request_id
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Unknown request id.');
  end if;
  if v.status <> 'ok' then
    return jsonb_build_object('ok', true, 'refunded', false);
  end if;
  update public.ai_usage_events set status = 'refunded' where id = v.id;
  update public.usage_counters
    set ai_credits = greatest(0, ai_credits - v.credits), updated_at = now()
    where workspace_id = v.workspace_id and month = v.month;
  return jsonb_build_object('ok', true, 'refunded', true, 'credits', v.credits);
end;
$$;


--
-- Name: analytics_interval_minutes(text, boolean); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.analytics_interval_minutes(p_provider text, p_full boolean) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when p_full then case p_provider
      when 'bluesky' then 15
      when 'mastodon' then 15
      when 'facebook' then 30
      when 'threads' then 30
      when 'instagram' then 60
      when 'tiktok' then 60
      when 'linkedin' then 60
      when 'youtube' then 60
      when 'x' then 180
      when 'pinterest' then 360
      else 60
    end
    else case p_provider
      when 'x' then 360
      when 'pinterest' then 360
      else 60
    end
  end
$$;


--
-- Name: billing_add_ai_generation(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.billing_add_ai_generation(p_workspace_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_month text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_new integer;
begin
  insert into public.usage_counters (workspace_id, month, ai_generations)
  values (p_workspace_id, v_month, 1)
  on conflict (workspace_id, month)
  do update set ai_generations = public.usage_counters.ai_generations + 1, updated_at = now()
  returning ai_generations into v_new;
  return v_new;
end;
$$;


--
-- Name: billing_count_post(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.billing_count_post() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if new.status is distinct from 'draft' then
    insert into public.usage_counters (workspace_id, month, posts)
    values (new.workspace_id, to_char(now() at time zone 'utc', 'YYYY-MM'), 1)
    on conflict (workspace_id, month)
    do update set posts = public.usage_counters.posts + 1, updated_at = now();
  end if;
  return new;
end;
$$;


--
-- Name: bump_updated_at(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.bump_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


--
-- Name: cancel_invite(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.cancel_invite(p_invite_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
  v_accepted timestamptz;
begin
  select workspace_id, accepted_at into v_ws, v_accepted
    from invites where id = p_invite_id;
  if not found then
    raise exception 'Invite not found.';
  end if;
  if v_accepted is not null then
    raise exception 'That invite was already accepted, remove the member instead.';
  end if;
  if not (
    workspace_role(v_ws) in ('owner', 'admin')
    or v_ws in (select id from workspaces where owner_id = auth.uid())
  ) then
    raise exception 'Only owners and admins can cancel invites.';
  end if;
  delete from invites where id = p_invite_id;
end $$;


--
-- Name: channel_alert_recipients(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_alert_recipients(p_ws uuid) RETURNS TABLE(user_id uuid, email text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'auth'
    AS $$
  select a.user_id, u.email::text
    from public.notif_admins(p_ws) a
    join auth.users u on u.id = a.user_id
   where u.email is not null;
$$;


--
-- Name: channel_alerts_due(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_alerts_due() RETURNS TABLE(channel_id uuid, workspace_id uuid, provider text, display_name text, kind text, ref_at timestamp with time zone, reason text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with logins as (
    select c.id, c.workspace_id, c.provider, c.display_name,
           coalesce(
             t.refresh_expires_at,
             case when t.refresh_token_secret_id is null and c.provider in ('linkedin', 'pinterest', 'tiktok', 'x', 'youtube')
                  then t.expires_at end
           ) as reconnect_by
      from public.connected_channels c
      join public.channel_tokens t on t.channel_id = c.id
     where c.status = 'connected'
  ), expiring as (
    select l.id, l.workspace_id, l.provider, l.display_name,
           case when l.reconnect_by <= now() + interval '1 day' then 'expiring_1d' else 'expiring_7d' end as kind,
           l.reconnect_by as ref_at, null::text as reason
      from logins l
     where l.reconnect_by > now() and l.reconnect_by <= now() + interval '7 days'
  ), dead as (
    select c.id, c.workspace_id, c.provider, c.display_name, 'dead_email'::text,
           coalesce(c.dead_since, c.updated_at) as ref_at, c.last_error
      from public.connected_channels c
     where c.status = 'expired'
       and coalesce(c.dead_since, c.updated_at) < now() - interval '12 hours'
       and coalesce(c.dead_since, c.updated_at) > now() - interval '14 days'
  )
  select x.* from (select * from expiring union all select * from dead) x
   where not exists (
     select 1 from public.channel_alerts_sent s
      where s.channel_id = x.id and s.kind = x.kind and s.ref_at = x.ref_at
   );
$$;


--
-- Name: channel_daily_next_slot(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_daily_next_slot(p_channel_id uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select min(sent_at) + interval '24 hours'
  from public.post_targets
  where channel_id = p_channel_id
    and status = 'sent'
    and sent_at >= now() - interval '24 hours';
$$;


--
-- Name: channel_daily_remaining(uuid, public.provider_key); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_daily_remaining(p_channel_id uuid, p_provider public.provider_key) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select public.provider_daily_limit(p_provider) - (
    select count(*)
    from public.post_targets
    where channel_id = p_channel_id
      and status = 'sent'
      and sent_at >= now() - interval '24 hours'
  );
$$;


--
-- Name: channel_health(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_health(p_workspace_id uuid) RETURNS TABLE(channel_id uuid, provider text, external_id text, status text, last_error text, token_stale boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select cc.id,
         cc.provider::text,
         cc.external_id,
         cc.status::text,
         cc.last_error,
         coalesce(ct.expires_at < now() - interval '1 hour', false)
  from public.connected_channels cc
  left join public.channel_tokens ct on ct.channel_id = cc.id
  where cc.workspace_id = p_workspace_id
    and public.is_workspace_member(p_workspace_id);
$$;


--
-- Name: channel_pool(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_pool(p_workspace_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_plan text;
begin
  if not (public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;

  v_plan := public.workspace_plan(p_workspace_id);

  return jsonb_build_object(
    'cap', (
      select pl.channels
      from public.plan_limits pl
      where pl.plan in (v_plan, 'free')
      order by (pl.plan = v_plan) desc
      limit 1
    ),
    'used', (
      select count(*)::int
      from public.connected_channels c
      join public.workspaces w on w.id = c.workspace_id
      where w.owner_id = (select owner_id from public.workspaces where id = p_workspace_id)
        and c.status <> 'revoked'
    )
  );
end $$;


--
-- Name: channel_purge_counts(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_purge_counts(p_channel uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select jsonb_build_object(
    'targets', (
      select count(*) from public.post_targets where channel_id = p_channel
    ),
    'scheduled', (
      select count(*) from public.post_targets
      where channel_id = p_channel and status = 'queued'
    ),
    -- Posts this channel is the LAST destination for -- the ones that vanish.
    'posts', (
      select count(*) from public.posts p
      where p.id in (select post_id from public.post_targets where channel_id = p_channel)
        and not exists (
          select 1 from public.post_targets t
          where t.post_id = p.id and t.channel_id <> p_channel
        )
    ),
    'comments', (
      select count(*) from public.comments where channel_id = p_channel
    ),
    'messages', (
      select count(*) from public.messages m
      where m.conversation_id in (
        select id from public.conversations where channel_id = p_channel
      )
    ),
    'conversations', (
      select count(*) from public.conversations where channel_id = p_channel
    ),
    'stats', (
      (select count(*) from public.channel_stats where channel_id = p_channel)
      + (select count(*) from public.channel_stats_history where channel_id = p_channel)
      + (select count(*) from public.post_stats where channel_id = p_channel)
    )
  );
$$;


--
-- Name: channel_slot(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.channel_slot(p_channel uuid) RETURNS bigint
    LANGUAGE sql IMMUTABLE
    AS $$
  select (hashtext(p_channel::text)::bigint & 2147483647)
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: job_queue; Type: TABLE; Schema: public
--

CREATE TABLE public.job_queue (
    id bigint NOT NULL,
    kind text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    run_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_at timestamp with time zone,
    locked_by text,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    last_error text,
    idempotency_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    requeue_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT job_queue_kind_check CHECK ((kind = ANY (ARRAY['publish_target'::text, 'refresh_token'::text, 'snapshot_analytics'::text, 'cleanup_media'::text, 'send_invite'::text, 'sync_avatars'::text, 'send_push'::text, 'delete_post_target'::text, 'sync_inbox'::text, 'sync_comments'::text, 'send_message'::text, 'reply_comment'::text, 'meta_subscribe'::text, 'moderate_comment'::text, 'auto_reply'::text, 'push_user'::text]))),
    CONSTRAINT job_queue_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'done'::text, 'failed'::text, 'dead'::text])))
);


--
-- Name: claim_job(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.claim_job(worker_id text) RETURNS public.job_queue
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  rec job_queue%rowtype;
begin
  select * into rec from job_queue
  where (status = 'queued' and run_at <= now())
     or (status = 'running' and locked_at < now() - interval '10 minutes')
  order by run_at, id
  for update skip locked
  limit 1;
  if rec.id is null then
    return null;
  end if;
  update job_queue
  set status = 'running', locked_at = now(), locked_by = worker_id,
      attempts = rec.attempts + 1, updated_at = now()
  where id = rec.id;
  rec.status := 'running';
  rec.attempts := rec.attempts + 1;
  rec.locked_at := now();
  rec.locked_by := worker_id;
  return rec;
end $$;


--
-- Name: claim_token_refresh(uuid, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.claim_token_refresh(p_channel_id uuid, p_seconds integer DEFAULT 30) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update channel_tokens
     set refresh_lock_until = now() + make_interval(secs => greatest(5, least(coalesce(p_seconds, 30), 120)))
   where channel_id = p_channel_id
     and (refresh_lock_until is null or refresh_lock_until < now());
  return found;
end $$;


--
-- Name: clear_billing_on_demotion(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.clear_billing_on_demotion() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  if new.role <> 'admin' and new.role <> 'owner' then
    new.can_manage_billing := false;
  end if;
  return new;
end $$;


--
-- Name: comment_set_status(uuid[], text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.comment_set_status(p_comments uuid[], p_status text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer;
begin
  if p_status not in ('new', 'resolved', 'ignored') then
    raise exception 'bad_status';
  end if;

  update public.comments c
     set status = p_status
   where c.id = any(p_comments)
     and c.is_own = false
     and exists (
       select 1 from public.workspace_members m
        where m.workspace_id = c.workspace_id
          and m.user_id = auth.uid()
          and m.status = 'active'
     );

  get diagnostics n = row_count;
  return n;
end;
$$;


--
-- Name: comments_auto_handle(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.comments_auto_handle() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  -- Our reply just landed: the comment it answers is handled.
  if new.is_own and new.parent_external_id is not null then
    update public.comments
       set status = 'replied'
     where workspace_id = new.workspace_id
       and platform = new.platform
       and external_id = new.parent_external_id
       and is_own = false
       and status in ('new', 'resolved', 'ignored');
  end if;

  -- A comment arrives whose answer is already stored: one sync page can be
  -- written parent-last, so check the reply side as well.
  if not new.is_own and new.status = 'new' and exists (
    select 1 from public.comments r
     where r.workspace_id = new.workspace_id
       and r.platform = new.platform
       and r.parent_external_id = new.external_id
       and r.is_own
  ) then
    new.status := 'replied';
  end if;

  return new;
end;
$$;


--
-- Name: community_mark_seen(uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.community_mark_seen(p_workspace uuid, p_section text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if p_section not in ('comments', 'messages') then
    raise exception 'bad_section';
  end if;
  if not exists (
    select 1 from public.workspace_members
    where workspace_id = p_workspace and user_id = auth.uid() and status = 'active'
  ) then
    raise exception 'not_a_member';
  end if;
  insert into public.community_reads (workspace_id, user_id)
  values (p_workspace, auth.uid())
  on conflict (workspace_id, user_id) do nothing;
  update public.community_reads
  set comments_seen_at = case when p_section = 'comments' then now() else comments_seen_at end,
      messages_seen_at = case when p_section = 'messages' then now() else messages_seen_at end,
      updated_at = now()
  where workspace_id = p_workspace and user_id = auth.uid();
end;
$$;


--
-- Name: community_unseen(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.community_unseen(p_workspace uuid) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with me as (select auth.uid() as uid),
  seen as (
    select comments_seen_at, messages_seen_at
    from public.community_reads
    where workspace_id = p_workspace and user_id = (select uid from me)
  ),
  c as (
    select count(*)::int as n
    from public.comments
    where workspace_id = p_workspace
      and status = 'new'
      and is_own = false
      and created_at > coalesce((select comments_seen_at from seen), 'epoch'::timestamptz)
  ),
  m as (
    select count(*)::int as n
    from public.messages msg
    join public.conversations cv on cv.id = msg.conversation_id
    where cv.workspace_id = p_workspace
      and msg.direction = 'in'
      and msg.sent_at > coalesce((select messages_seen_at from seen), 'epoch'::timestamptz)
  )
  select case
    when exists (
      select 1 from public.workspace_members wm
      where wm.workspace_id = p_workspace
        and wm.user_id = (select uid from me)
        and wm.status = 'active'
    ) then jsonb_build_object('comments', (select n from c), 'messages', (select n from m))
    else jsonb_build_object('comments', 0, 'messages', 0)
  end
$$;


--
-- Name: complete_job(bigint, boolean, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.complete_job(job_id bigint, ok boolean, err text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  a integer;
  m integer;
  k text;
  pt uuid;
  pid uuid;
  rid text;
  rurl text;
begin
  select attempts, max_attempts, kind,
         nullif(payload->>'post_target_id', '')::uuid
    into a, m, k, pt
  from job_queue
  where id = job_id;
  if not found then
    return;
  end if;

  if ok then
    update job_queue
    set status = 'done', last_error = null,
        locked_at = null, locked_by = null, updated_at = now()
    where id = job_id;
    return;
  end if;

  if a >= m then
    update job_queue
    set status = 'dead', last_error = err,
        locked_at = null, locked_by = null, updated_at = now()
    where id = job_id;

    if k = 'publish_target' and pt is not null then
      select remote_id, remote_url into rid, rurl
      from post_targets
      where id = pt and status in ('queued', 'publishing');
      if found then
        if coalesce(rid, '') <> '' then
          -- It did publish; record success rather than failing a live post.
          perform mark_target_sent(pt, rid, coalesce(rurl, ''));
        else
          update post_targets
          set status = 'failed',
              last_error = coalesce(err, 'publish job ran out of attempts'),
              updated_at = now()
          where id = pt and status in ('queued', 'publishing');
          select post_id into pid from post_targets where id = pt;
          if pid is not null then
            perform rollup_post_status(pid);
          end if;
        end if;
      end if;
    end if;
    return;
  end if;

  update job_queue
  set status = 'queued', last_error = err,
      locked_at = null, locked_by = null,
      run_at = now() + (power(2, least(a, 3))::text || ' minutes')::interval,
      updated_at = now()
  where id = job_id;
end $$;


--
-- Name: content_bank_default(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.content_bank_default(p_workspace_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_id uuid;
begin
  if auth.uid() is not null and not public.is_workspace_member(p_workspace_id) then
    raise exception 'not a member of this workspace' using errcode = 'insufficient_privilege';
  end if;
  select id into v_id from public.content_banks
    where workspace_id = p_workspace_id and is_default;
  if v_id is not null then
    return v_id;
  end if;
  -- Serialise concurrent first uses of the same workspace.
  perform pg_advisory_xact_lock(hashtext('content_bank_default:' || p_workspace_id::text));
  select id into v_id from public.content_banks
    where workspace_id = p_workspace_id and is_default;
  if v_id is not null then
    return v_id;
  end if;
  select id into v_id from public.content_banks
    where workspace_id = p_workspace_id order by created_at limit 1;
  if v_id is not null then
    update public.content_banks set is_default = true where id = v_id;
    return v_id;
  end if;
  insert into public.content_banks (workspace_id, name, is_default, created_by)
    values (p_workspace_id, 'Main', true, auth.uid())
    returning id into v_id;
  return v_id;
end $$;


--
-- Name: content_bank_folder_check(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.content_bank_folder_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_bank_ws uuid;
  v_cursor uuid;
  v_depth integer := 1;
begin
  select workspace_id into v_bank_ws from public.content_banks where id = new.bank_id;
  if v_bank_ws is distinct from new.workspace_id then
    raise exception 'bank_mismatch: that bank belongs to another workspace' using errcode = 'check_violation';
  end if;
  v_cursor := new.parent_id;
  while v_cursor is not null loop
    if v_cursor = new.id then
      raise exception 'folder_loop: a folder can''t go inside itself' using errcode = 'check_violation';
    end if;
    v_depth := v_depth + 1;
    if v_depth > 6 then
      raise exception 'folder_depth: folders go at most 6 levels deep' using errcode = 'check_violation';
    end if;
    select parent_id into v_cursor from public.content_bank_folders
      where id = v_cursor and bank_id = new.bank_id;
    if not found then
      raise exception 'bank_mismatch: that folder is in another bank' using errcode = 'check_violation';
    end if;
  end loop;
  return new;
end $$;


--
-- Name: content_bank_import_candidates(uuid, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.content_bank_import_candidates(p_workspace_id uuid, p_limit integer DEFAULT 20) RETURNS TABLE(post_target_id uuid, provider text, caption text, remote_url text, sent_at timestamp with time zone, likes integer, comments integer, shares integer, views bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- One row per distinct caption (a post sent to 4 channels shows once, with
  -- its best channel), then the best of those first.
  select best.post_target_id, best.provider, best.caption, best.remote_url,
         best.sent_at, best.likes, best.comments, best.shares, best.views
  from (
    select distinct on (scored.caption_key) scored.*
    from (
      select t.id as post_target_id, t.provider::text as provider,
             coalesce(nullif(trim(t.caption), ''), p.body) as caption,
             md5(lower(coalesce(nullif(trim(t.caption), ''), p.body))) as caption_key,
             t.remote_url, t.sent_at,
             coalesce(s.likes, 0) as likes, coalesce(s.comments, 0) as comments,
             coalesce(s.shares, 0) as shares, s.views,
             coalesce(s.likes, 0) + 2 * coalesce(s.comments, 0) + 3 * coalesce(s.shares, 0)
               + coalesce(s.views, 0) / 100.0 as score
      from public.post_targets t
      join public.posts p on p.id = t.post_id
      left join public.post_stats s on s.post_target_id = t.id
      where p.workspace_id = p_workspace_id
        and t.status = 'sent'
        and char_length(coalesce(nullif(trim(t.caption), ''), p.body)) >= 20
        -- Skip it when this post's same caption was already imported from any
        -- of its channels.
        and not exists (
          select 1
          from public.content_bank_items b
          join public.post_targets bt on bt.id = b.source_post_target_id
          where b.workspace_id = p_workspace_id
            and bt.post_id = t.post_id
            and coalesce(nullif(trim(bt.caption), ''), p.body) = coalesce(nullif(trim(t.caption), ''), p.body)
        )
    ) scored
    order by scored.caption_key, scored.score desc
  ) best
  order by best.score desc, best.sent_at desc nulls last
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;


--
-- Name: content_bank_item_check(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.content_bank_item_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_bank_ws uuid;
  v_folder_bank uuid;
begin
  if new.bank_id is null then
    new.bank_id := public.content_bank_default(new.workspace_id);
  end if;
  select workspace_id into v_bank_ws from public.content_banks where id = new.bank_id;
  if v_bank_ws is distinct from new.workspace_id then
    raise exception 'bank_mismatch: that bank belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.folder_id is not null then
    select bank_id into v_folder_bank from public.content_bank_folders where id = new.folder_id;
    if v_folder_bank is distinct from new.bank_id then
      raise exception 'bank_mismatch: that folder is in another bank' using errcode = 'check_violation';
    end if;
  end if;
  if new.kind = 'media' and new.media_id is null then
    raise exception 'media_missing: a media item needs a file' using errcode = 'check_violation';
  end if;
  if new.media_id is not null and not exists (
    select 1 from public.media_assets m
    where m.id = new.media_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: content_bank_search(uuid, text, integer, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.content_bank_search(p_workspace_id uuid, p_query text, p_limit integer DEFAULT 5, p_bank_id uuid DEFAULT NULL::uuid) RETURNS TABLE(id uuid, kind text, title text, body text, use_for text, pinned boolean, source_url text, rank real)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  with bank as (
    select coalesce(
      (select b.id from public.content_banks b where b.id = p_bank_id and b.workspace_id = p_workspace_id),
      (select b.id from public.content_banks b where b.workspace_id = p_workspace_id and b.is_default)
    ) as id
  ),
  words as (
    select distinct w
    from regexp_split_to_table(lower(left(coalesce(p_query, ''), 500)), '[^[:alnum:]]+') as w
    where char_length(w) >= 3
    limit 24
  ),
  q as (
    select case when count(*) = 0 then null
      else to_tsquery('simple', string_agg(quote_literal(w), ' | '))
    end as tsq
    from words
  ),
  fixed as (
    select i.id, i.kind, i.title, i.body, i.use_for, i.pinned, i.source_url,
           (case when i.kind = 'brand' then 2000 else 1000 end)::real as rank
    from public.content_bank_items i, bank
    where i.workspace_id = p_workspace_id and i.bank_id = bank.id
      and (i.kind = 'brand' or i.pinned)
    order by (i.kind = 'brand') desc, i.updated_at desc
    limit 6
  ),
  matched as (
    select i.id, i.kind, i.title, i.body, i.use_for, i.pinned, i.source_url,
           ts_rank(i.search, q.tsq) as rank
    from public.content_bank_items i, q, bank
    where q.tsq is not null
      and i.workspace_id = p_workspace_id
      and i.bank_id = bank.id
      and i.kind <> 'brand'
      and not i.pinned
      and i.search @@ q.tsq
    order by rank desc, i.updated_at desc
    limit greatest(1, least(coalesce(p_limit, 5), 10))
  )
  select f.id, f.kind, f.title, left(f.body, 1500), f.use_for, f.pinned, f.source_url, f.rank from fixed f
  union all
  select m.id, m.kind, m.title, left(m.body, 1500), m.use_for, m.pinned, m.source_url, m.rank from matched m
  order by rank desc;
$$;


--
-- Name: invites; Type: TABLE; Schema: public
--

CREATE TABLE public.invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    email text NOT NULL,
    role public.team_role DEFAULT 'member'::public.team_role NOT NULL,
    all_channels boolean DEFAULT false NOT NULL,
    token uuid DEFAULT gen_random_uuid() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    invited_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    emailed_at timestamp with time zone,
    providers public.provider_key[] DEFAULT '{}'::public.provider_key[] NOT NULL
);


--
-- Name: create_invite(uuid, text, public.team_role, boolean, public.provider_key[]); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role DEFAULT 'member'::public.team_role, p_all_channels boolean DEFAULT false, p_providers public.provider_key[] DEFAULT '{}'::public.provider_key[]) RETURNS public.invites
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_email text := lower(trim(p_email));
  v_row invites%rowtype;
  v_providers provider_key[] := coalesce(p_providers, '{}');
begin
  if v_email = '' or v_email not like '%@%.%' then
    raise exception 'Enter a valid email address.';
  end if;
  if p_role = 'owner' then
    raise exception 'Cannot invite another owner.';
  end if;
  if not (
    workspace_role(p_workspace_id) in ('owner', 'admin')
    or p_workspace_id in (select id from workspaces where owner_id = auth.uid())
  ) then
    raise exception 'Only owners and admins can invite.';
  end if;
  -- Refresh a pending invite for the same email instead of duplicating.
  select * into v_row from invites
   where workspace_id = p_workspace_id
     and lower(email) = v_email
     and accepted_at is null
   order by created_at desc
   limit 1;
  if found then
    update invites
       set role = p_role,
           all_channels = p_all_channels,
           providers = v_providers,
           expires_at = now() + interval '7 days',
           invited_by = auth.uid(),
           emailed_at = null
     where id = v_row.id
    returning * into v_row;
    return v_row;
  end if;
  insert into invites (workspace_id, email, role, all_channels, providers, invited_by)
  values (p_workspace_id, v_email, p_role, p_all_channels, v_providers, auth.uid())
  returning * into v_row;
  return v_row;
end $$;


--
-- Name: defer_job(bigint, timestamp with time zone); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.defer_job(p_job_id bigint, p_run_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update public.job_queue
  set status = 'queued',
      run_at = p_run_at,
      locked_at = null,
      locked_by = null,
      attempts = greatest(attempts - 1, 0),  -- claim_job incremented it; undo
      updated_at = now()
  where id = p_job_id and status = 'running';
end $$;


--
-- Name: enforce_channel_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_channel_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  select channels into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then return new; end if;
  -- The pool belongs to the OWNER of the workspace receiving the channel:
  -- every live channel row across all workspaces they own counts.
  select count(*) into v_count
    from public.connected_channels c
    join public.workspaces w on w.id = c.workspace_id
    where w.owner_id = (select owner_id from public.workspaces where id = new.workspace_id)
      and c.status <> 'revoked';
  if v_count >= v_limit then
    raise exception 'CHANNEL_LIMIT: Your plan allows % connected channel% across your teams. Disconnect one or upgrade to add more.',
      v_limit, case when v_limit = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return new;
end $$;


--
-- Name: FUNCTION enforce_channel_limit(); Type: COMMENT; Schema: public
--

COMMENT ON FUNCTION public.enforce_channel_limit() IS 'Channel cap = one shared pool across every workspace the owner runs.';


--
-- Name: enforce_content_bank_count(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_content_bank_count() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  select banks into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then
    return new;
  end if;
  select count(*) into v_count from public.content_banks where workspace_id = new.workspace_id;
  if v_count >= v_limit then
    raise exception 'bank_count_limit: your plan includes % content banks', v_limit
      using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: enforce_content_bank_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_content_bank_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  if new.kind = 'brand' then
    return new;
  end if;
  select bank_items into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then
    return new;
  end if;
  select count(*) into v_count
    from public.content_bank_items
    where workspace_id = new.workspace_id and kind <> 'brand';
  if v_count >= v_limit then
    raise exception 'bank_limit: your plan includes % content bank items', v_limit
      using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: enforce_daily_post_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_daily_post_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_sent  integer;
begin
  -- Only live/queued targets occupy the window. Drafts and sent/failed rows
  -- are not a publish attempt.
  if new.status not in ('pending', 'needs_approval', 'queued') then
    return new;
  end if;

  v_limit := public.provider_daily_limit(new.provider);
  if v_limit is null then
    return new;
  end if;

  select count(*) into v_sent
    from public.post_targets
    where channel_id = new.channel_id
      and status = 'sent'
      and sent_at >= now() - interval '24 hours'
      and id <> new.id;

  if v_sent >= v_limit then
    raise exception
      'POST_LIMIT: % allows % posts per 24 hours, this channel has reached that limit. It frees up as earlier posts age out of the window.',
      new.provider, v_limit
      using errcode = 'P0001';
  end if;

  return new;
end $$;


--
-- Name: enforce_link_block_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_link_block_limit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  v_limit constant integer := 15;
  v_count integer;
begin
  if new.deleted_at is not null or coalesce(current_setting('sosial.link_release', true), '') = 'on' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.deleted_at is null and old.page_id = new.page_id then
    return new;
  end if;
  -- One writer at a time per page, so two quick adds can't both squeeze in.
  perform pg_advisory_xact_lock(hashtext('link_block_limit:' || new.page_id::text));
  select count(*) into v_count
  from public.link_blocks
  where page_id = new.page_id and deleted_at is null and id <> new.id;
  if v_count >= v_limit then
    raise exception 'link_block_limit: a page holds up to % layers', v_limit using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: enforce_link_page_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_link_page_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  select link_pages into v_limit from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then
    return new;
  end if;
  select count(*) into v_count from public.link_pages where workspace_id = new.workspace_id;
  if v_count >= v_limit then
    raise exception 'link_page_limit: your plan includes % link pages', v_limit using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: enforce_scheduled_post_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_scheduled_post_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
  v_ws uuid;
begin
  select workspace_id into v_ws from public.posts where id = new.post_id;
  select scheduled_posts_per_channel into v_limit
    from public.plan_limits where plan = public.workspace_plan(v_ws);
  if v_limit is null then return new; end if;
  select count(*) into v_count
    from public.post_targets
    where channel_id = new.channel_id and status not in ('sent', 'skipped');
  if v_count >= v_limit then
    raise exception 'POST_LIMIT: This channel already has % scheduled posts, your plan''s limit. Publish or remove one, or upgrade.',
      v_limit
      using errcode = 'P0001';
  end if;
  return new;
end $$;


--
-- Name: enforce_seat_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_seat_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  if new.status = 'removed' then return new; end if;
  select users into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then return new; end if;
  select count(*) into v_count
    from public.workspace_members
    where workspace_id = new.workspace_id and status <> 'removed';
  if v_count >= v_limit then
    raise exception 'SEAT_LIMIT: Your plan includes % team member%. Upgrade to add more.',
      v_limit, case when v_limit = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return new;
end $$;


--
-- Name: enforce_single_open_report(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_single_open_report() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if exists (
    select 1 from reports
    where user_id = new.user_id
      and status in ('open', 'triaged')
  ) then
    raise exception 'SUPPORT_TICKET_OPEN: you already have an open ticket';
  end if;
  return new;
end $$;


--
-- Name: enforce_watermark_required(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_watermark_required() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if exists (
    select 1 from public.plan_limits
    where plan = public.workspace_plan(new.id) and watermark_required
  ) then
    new.show_watermark := true;
  end if;
  return new;
end $$;


--
-- Name: enforce_workspace_limit(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enforce_workspace_limit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_limit integer;
  v_count integer;
begin
  select workspaces into v_limit
    from public.plan_limits where plan = public.owner_plan(new.owner_id);
  if v_limit is null then return new; end if;
  select count(*) into v_count from public.workspaces where owner_id = new.owner_id;
  if v_count >= v_limit then
    raise exception 'WORKSPACE_LIMIT: Your plan allows % workspace%. Upgrade to create more.',
      v_limit, case when v_limit = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return new;
end $$;


--
-- Name: enqueue_analytics_refresh(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_analytics_refresh() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  m bigint := floor(extract(epoch from now()) / 60);
  n integer := 0;
  k integer := 0;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id),
         now(),
         'snapshot:full:' || cc.id::text || ':' || (m / i.full_iv)::text
  from connected_channels cc
  cross join lateral (select analytics_interval_minutes(cc.provider::text, true) as full_iv) i
  where cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
    and m % i.full_iv < 15
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;

  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'followers_only', true),
         now(),
         'snapshot:followers:' || cc.id::text || ':' || (m / i.f_iv)::text
  from connected_channels cc
  cross join lateral (
    select analytics_interval_minutes(cc.provider::text, true) as full_iv,
           analytics_interval_minutes(cc.provider::text, false) as f_iv
  ) i
  where cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
    and m % i.full_iv >= 15
    and m % i.f_iv < 15
  on conflict (idempotency_key) do nothing;
  get diagnostics k = row_count;
  return n + k;
end $$;


--
-- Name: enqueue_auto_reply(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_auto_reply() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  begin
    insert into public.job_queue (kind, payload, run_at, idempotency_key)
    values (
      'auto_reply',
      jsonb_build_object('target_kind', TG_ARGV[0], 'target_id', NEW.id),
      now(),
      'auto_reply:' || TG_ARGV[0] || ':' || NEW.id::text
    )
    on conflict (idempotency_key) do nothing;
  exception when others then
    raise warning 'auto_reply enqueue failed for % %: %', TG_ARGV[0], NEW.id, SQLERRM;
  end;
  return NEW;
end;
$$;


--
-- Name: enqueue_auto_reply_send(uuid, text, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_auto_reply_send(p_event uuid, p_kind text, p_payload jsonb, p_run_at timestamp with time zone) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_job bigint;
begin
  if p_kind not in ('reply_comment', 'send_message') then
    raise exception 'bad_auto_reply_kind';
  end if;
  if not exists (
    select 1 from public.auto_reply_events
     where id = p_event and status = 'queued'
  ) then
    raise exception 'auto_reply_event_not_queued';
  end if;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    p_kind,
    p_payload || jsonb_build_object('auto_event_id', p_event),
    coalesce(p_run_at, now()),
    'auto_send:' || p_event::text
  )
  on conflict (idempotency_key) do update set updated_at = now()
  returning id into v_job;

  update public.auto_reply_events
     set job_id = v_job
   where id = p_event;

  return v_job;
end;
$$;


--
-- Name: enqueue_daily_snapshots(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_daily_snapshots() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id),
         now(),
         'snapshot:' || cc.id::text || ':' || to_char(date_trunc('day', now()), 'YYYYMMDD')
  from connected_channels cc
  where cc.status = 'connected'
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: enqueue_due_posts(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_due_posts() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'publish_target',
         jsonb_build_object('post_target_id', pt.id),
         now(),
         'publish_target:' || pt.id::text
  from post_targets pt
  join posts p on p.id = pt.post_id
  where pt.status = 'queued'
    and (pt.scheduled_at is null or pt.scheduled_at <= now())
    and (p.scheduled_at is null or p.scheduled_at <= now())
    -- draft/approval/failed posts never auto-fire; sent/partial allow retries
    and p.status in ('queued', 'publishing', 'partial', 'sent')
  on conflict (idempotency_key) do update
    set status = 'queued',
        attempts = 0,
        requeue_count = job_queue.requeue_count + 1,
        run_at = now(),
        last_error = null,
        locked_at = null,
        locked_by = null,
        updated_at = now()
    where job_queue.status in ('dead', 'failed')
      and job_queue.requeue_count < 3;
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: enqueue_expiring_tokens(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_expiring_tokens() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
  six_hour text := to_char(now(), 'YYYYMMDD') || '-' || (extract(hour from now())::int / 6)::text;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'refresh_token',
         jsonb_build_object('channel_id', cc.id),
         now(),
         case
           when cc.status = 'expired' then 'refresh_token:' || cc.id::text || ':heal:' || six_hour
           else 'refresh_token:' || cc.id::text || ':' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24')
         end
  from connected_channels cc
  join channel_tokens ct on ct.channel_id = cc.id
  where (
      cc.status = 'connected'
      and (
        (
          cc.provider in ('tiktok', 'x', 'linkedin', 'pinterest', 'youtube', 'bluesky', 'gmb')
          and ct.expires_at is not null
          and ct.expires_at <= now() + interval '60 minutes'
        )
        or (
          cc.provider = 'threads'
          and (ct.expires_at is null or ct.expires_at <= now() + interval '15 days')
        )
      )
    )
    or (
      cc.status = 'expired'
      and (
        (
          cc.provider in ('tiktok', 'x', 'linkedin', 'pinterest', 'youtube', 'gmb')
          and ct.refresh_token_secret_id is not null
        )
        or (
          cc.provider in ('threads', 'bluesky', 'mastodon')
          and ct.access_token_secret_id is not null
        )
      )
    )
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: enqueue_hourly_follower_snapshots(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_hourly_follower_snapshots() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'followers_only', true),
         now(),
         'snapshot:followers:' || cc.id::text || ':' || to_char(now(), 'YYYYMMDDHH24')
  from connected_channels cc
  where cc.status = 'connected'
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: enqueue_media_cleanup_on_post_delete(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_media_cleanup_on_post_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if to_regclass('pg_temp._post_media_snapshot') is null then
    return null; -- post had no media
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'cleanup_media',
         jsonb_build_object('media_id', s.media_id),
         now(),
         'cleanup_media:' || s.media_id::text
  from pg_temp._post_media_snapshot s
  where s.post_id = old.id
    -- keep media still attached to any surviving post
    and not exists (select 1 from public.post_media pm where pm.media_id = s.media_id)
  on conflict (idempotency_key) do nothing;
  -- Consume this post's snapshot rows so batch deletes don't double-process.
  delete from pg_temp._post_media_snapshot where post_id = old.id;
  return null;
end;
$$;


--
-- Name: enqueue_remote_deletes_after(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_remote_deletes_after() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if to_regclass('pg_temp._post_targets_snapshot') is null then
    return null;
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select 'delete_post_target',
         jsonb_build_object('post_target_id', s.post_target_id),
         now(),
         'delete_post_target:' || s.post_target_id::text
  from pg_temp._post_targets_snapshot s
  on conflict (idempotency_key) do nothing;
  -- WHERE is REQUIRED: pg-safeupdate rejects bare DELETEs, which aborts
  -- the whole posts-delete transaction ("DELETE requires a WHERE clause").
  delete from pg_temp._post_targets_snapshot where post_target_id is not null;
  return null;
end;
$$;


--
-- Name: enqueue_remote_deletes_on_post_delete(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_remote_deletes_on_post_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  if to_regclass('pg_temp._post_targets_snapshot') is null then
    create temp table _post_targets_snapshot (
      post_target_id uuid not null
    ) on commit drop;
  end if;
  insert into _post_targets_snapshot (post_target_id)
  select id from public.post_targets
  where post_id = old.id and remote_id is not null and remote_id <> '';
  return old;
end;
$$;


--
-- Name: enqueue_reply_comment(uuid, uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_reply_comment(p_channel uuid, p_comment uuid, p_text text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
      'text', btrim(p_text)
    ),
    now(),
    'reply_comment:' || gen_random_uuid()::text
  );
end;
$$;


--
-- Name: enqueue_send_message(uuid, uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'send_message',
    jsonb_build_object(
      'channel_id', p_channel,
      'conversation_id', p_conversation,
      'text', btrim(p_text)
    ),
    now(),
    'send_message:' || gen_random_uuid()::text
  );
end;
$$;


--
-- Name: enqueue_target_job(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_target_job() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if new.status = 'queued' and coalesce(new.remote_id, '') = '' then
    insert into job_queue (kind, payload, run_at, idempotency_key)
    values (
      'publish_target',
      jsonb_build_object('post_target_id', new.id),
      greatest(now(), coalesce(new.scheduled_at, now())),
      'publish_target:' || new.id::text
    )
    on conflict (idempotency_key) do update
      set status = 'queued',
          attempts = 0,
          run_at = greatest(now(), coalesce(new.scheduled_at, now())),
          last_error = null,
          locked_at = null,
          locked_by = null,
          updated_at = now()
      where job_queue.status in ('queued', 'running', 'dead', 'failed');
  end if;
  return null;
end $$;


--
-- Name: enqueue_unified_sync(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_unified_sync() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id),
         now(),
         k.kind::text || ':' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky'))
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;


--
-- Name: enqueue_unified_sync_on_demand(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.enqueue_unified_sync_on_demand(p_workspace uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id, 'on_demand', true, 'workspace_id', p_workspace),
         now(),
         k.kind::text || ':od:' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.workspace_id = p_workspace
    and c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in ('facebook','instagram','mastodon','bluesky','threads','youtube'))
      or (k.kind = 'sync_inbox' and c.provider in ('facebook','instagram','mastodon','bluesky'))
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;


--
-- Name: get_publish_bundle(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.get_publish_bundle(target_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
      'instance_url', cc.instance_url, 'metadata', cc.metadata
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
end $$;


--
-- Name: guard_workspace_member_write(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.guard_workspace_member_write() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  v_is_owner boolean;
begin
  -- Only direct client writes are checked; definer functions, the service
  -- role and migrations run as other roles.
  if current_user <> 'authenticated' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    v_is_owner := exists (select 1 from workspaces w where w.id = old.workspace_id and w.owner_id = auth.uid())
      or workspace_role(old.workspace_id) = 'owner';
    if old.role = 'owner' then
      raise exception 'The workspace owner cannot be removed this way.';
    end if;
    if not v_is_owner and old.role = 'admin' and old.user_id is distinct from auth.uid() then
      raise exception 'Admins can only change members.';
    end if;
    return old;
  end if;

  v_is_owner := exists (select 1 from workspaces w where w.id = new.workspace_id and w.owner_id = auth.uid())
    or workspace_role(new.workspace_id) = 'owner';

  if tg_op = 'INSERT' then
    -- The one legitimate owner row: the creator adding themselves right after
    -- creating the workspace (/api/workspace/create).
    if new.role = 'owner' and not (
      new.user_id = auth.uid()
      and exists (select 1 from workspaces w where w.id = new.workspace_id and w.owner_id = auth.uid())
    ) then
      raise exception 'Ownership cannot be granted this way.';
    end if;
    if new.can_manage_billing and not v_is_owner then
      raise exception 'Only the workspace owner can let an admin manage billing.';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.workspace_id <> old.workspace_id then
    raise exception 'A teammate cannot be moved to another workspace.';
  end if;
  if (new.role = 'owner') <> (old.role = 'owner') then
    raise exception 'Ownership cannot be granted or removed this way.';
  end if;
  if new.can_manage_billing is distinct from old.can_manage_billing and not v_is_owner then
    raise exception 'Only the workspace owner can let an admin manage billing.';
  end if;
  if not v_is_owner and old.role in ('owner', 'admin') and old.user_id is distinct from auth.uid() then
    raise exception 'Admins can only change members.';
  end if;
  return new;
end $$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end $$;


--
-- Name: hook_before_user_created(jsonb); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.hook_before_user_created(event jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_email text := lower(btrim(coalesce(event #>> '{user,email}', '')));
  provider text := coalesce(event #>> '{user,app_metadata,provider}', 'email');
  v_domain text := split_part(lower(btrim(coalesce(event #>> '{user,email}', ''))), '@', 2);
  gkey text;
  n int;
  reason text;
  msg text;
begin
  begin
    if v_email = '' or v_domain = '' then
      return '{}'::jsonb;
    end if;

    -- 1. Throwaway inbox (also its subdomains), any provider.
    if exists (
      select 1 from signup_blocked_domains b
       where b.domain = v_domain or v_domain like '%.' || b.domain
    ) then
      reason := 'disposable';
      msg := 'Please use a permanent email address.';
    end if;

    -- 2. One Gmail inbox, one account.
    if reason is null then
      gkey := signup_gmail_key(v_email);
      if gkey is not null and exists (
        select 1 from auth.users u where signup_gmail_key(u.email) = gkey
      ) then
        reason := 'gmail_alias';
        msg := 'An account with this email already exists. Sign in instead.';
      end if;
    end if;

    if reason is null and provider = 'email' then
      -- 3. Same uncommon domain, 5 an hour.
      if not signup_is_big_provider(v_domain) then
        select count(*) into n from auth.users u
         where u.created_at > now() - interval '1 hour'
           and split_part(lower(u.email), '@', 2) = v_domain;
        if n >= 5 then
          reason := 'domain_burst';
          msg := 'Too many sign-ups from this email domain. Try again later.';
        end if;
      end if;
    end if;

    if reason is null and provider = 'email' then
      -- 4. Unconfirmed flood.
      select count(*) into n from auth.users u
       where u.created_at > now() - interval '1 hour'
         and u.email_confirmed_at is null
         and coalesce(u.raw_app_meta_data ->> 'provider', 'email') = 'email';
      if n >= 30 then
        reason := 'unconfirmed_flood';
        msg := 'Sign-up is busy right now. Try again in a few minutes, or continue with Google.';
      end if;
    end if;

    if reason is null and provider = 'email' then
      -- 5. Global burst.
      select count(*) into n from auth.users u
       where u.created_at > now() - interval '10 minutes'
         and coalesce(u.raw_app_meta_data ->> 'provider', 'email') = 'email';
      if n >= 20 then
        reason := 'global_burst';
        msg := 'Sign-up is busy right now. Try again in a few minutes, or continue with Google.';
      end if;
    end if;

    if reason is null then
      return '{}'::jsonb;
    end if;

    insert into signup_rejections (email, reason) values (left(v_email, 320), reason);
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', msg));
  exception when others then
    -- Never lock real people out because of a bug here.
    return '{}'::jsonb;
  end;
end;
$$;


--
-- Name: is_app_admin(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.is_app_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (select 1 from app_admins where user_id = auth.uid());
$$;


--
-- Name: is_self_hosted(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.is_self_hosted() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'private'
    AS $$
  select exists (
    select 1 from private.integration_keys
    where name = 'self_hosted' and lower(value) in ('true', '1', 'yes')
  );
$$;


--
-- Name: is_workspace_member(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.is_workspace_member(w_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1 from workspace_members
    where workspace_id = w_id and user_id = auth.uid() and status = 'active'
  );
$$;


--
-- Name: leave_workspace(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.leave_workspace(p_workspace_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_role team_role;
begin
  select role into v_role
    from workspace_members
   where workspace_id = p_workspace_id
     and user_id = auth.uid()
     and status = 'active';
  if not found then
    raise exception 'You are not a member of this workspace.';
  end if;
  if v_role = 'owner' then
    raise exception 'Owners cannot leave, transfer ownership first.';
  end if;
  update workspace_members set status = 'removed'
   where workspace_id = p_workspace_id
     and user_id = auth.uid()
     and status = 'active';
end $$;


--
-- Name: link_badge_status(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_badge_status(p_page_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.link_pages where id = p_page_id;
  if v_ws is null or not public.is_workspace_member(v_ws) then
    raise exception 'page_not_found' using errcode = 'check_violation';
  end if;
  return jsonb_build_object(
    'paid', public.workspace_plan(v_ws) <> 'free',
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('provider', i.provider, 'username', i.username, 'checked_at', i.checked_at) order by i.provider, i.username)
      from public.channel_identities i
      join public.connected_channels c on c.id = i.channel_id and c.workspace_id = v_ws
      where i.workspace_id = v_ws and c.status = 'connected' and i.checked_at > now() - interval '45 days'
    ), '[]'::jsonb)
  );
end $$;


--
-- Name: link_block_check(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_block_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_item jsonb;
begin
  if not exists (select 1 from public.link_pages p where p.id = new.page_id and p.workspace_id = new.workspace_id) then
    raise exception 'page_mismatch: that page belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.media_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.media_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.media2_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.media2_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  -- An icon picture (p188) must be this workspace's file too.
  if new.style -> 'icon' ->> 'media_id' is not null and not exists (
    select 1 from public.media_assets m
    where m.id::text = new.style -> 'icon' ->> 'media_id' and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  -- A collection's products (p192): web links, and photos from this workspace.
  if new.kind = 'collection' and jsonb_typeof(new.data -> 'items') = 'array' then
    for v_item in select * from jsonb_array_elements(new.data -> 'items') loop
      if coalesce(v_item ->> 'url', '') !~* '^https?://' or char_length(v_item ->> 'url') > 2000 then
        raise exception 'url_check: product links must start with http:// or https://' using errcode = 'check_violation';
      end if;
      if v_item ->> 'media_id' is not null and not exists (
        select 1 from public.media_assets m
        where m.id::text = v_item ->> 'media_id' and m.workspace_id = new.workspace_id
      ) then
        raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
      end if;
    end loop;
  end if;
  if new.kind = 'dropdown' and jsonb_typeof(new.data -> 'links') = 'array' then
    for v_item in select * from jsonb_array_elements(new.data -> 'links') loop
      if coalesce(v_item ->> 'url', '') !~* '^https?://' or char_length(v_item ->> 'url') > 2000 then
        raise exception 'url_check: dropdown links must start with http:// or https://' using errcode = 'check_violation';
      end if;
    end loop;
  end if;
  return new;
end $$;


--
-- Name: link_page_analytics(uuid, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_analytics(p_page_id uuid, p_days integer) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  with r as (
    select (current_date - (greatest(1, least(p_days, 366)) - 1))::date as since
  ),
  ev as (
    select * from public.link_events where page_id = p_page_id and created_at >= current_date
  ),
  days as (
    select d.day, d.views, d.visitors, d.clicks
      from public.link_stats_daily d, r where d.page_id = p_page_id and d.day >= r.since and d.day < current_date
    union all
    select current_date, count(*) filter (where kind = 'view'), count(distinct visitor) filter (where kind = 'view'), count(*) filter (where kind = 'click')
      from ev having count(*) > 0
  ),
  dims as (
    select dim, key, sum(views)::bigint as views, sum(clicks)::bigint as clicks from (
      select x.dim, x.key, x.views::bigint, x.clicks::bigint
        from public.link_stats_dims x, r where x.page_id = p_page_id and x.day >= r.since and x.day < current_date
      union all
      select 'referrer', referrer, count(*), 0 from ev where kind = 'view' and referrer is not null group by referrer
      union all
      select 'country', country, count(*) filter (where kind = 'view'), count(*) filter (where kind = 'click') from ev where country is not null group by country
      union all
      select 'device', device, count(*) filter (where kind = 'view'), count(*) filter (where kind = 'click') from ev where device is not null group by device
      union all
      select 'block', block_id::text, 0, count(*) from ev where kind = 'click' and block_id is not null group by block_id
      union all
      select 'item', block_id::text || ':' || item, 0, count(*) from ev where kind = 'click' and block_id is not null and item is not null group by block_id, item
    ) u
    group by dim, key
  )
  select jsonb_build_object(
    'days', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'views', views, 'visitors', visitors, 'clicks', clicks) order by day) from days), '[]'::jsonb),
    'dims', coalesce((select jsonb_agg(jsonb_build_object('dim', dim, 'key', key, 'views', views, 'clicks', clicks)) from dims), '[]'::jsonb)
  );
$$;


--
-- Name: link_page_check(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_renamed boolean;
begin
  new.handle := lower(new.handle);
  if new.handle = any (array[
    'admin', 'api', 'app', 'auth', 'billing', 'blog', 'compare', 'dashboard', 'docs', 'help', 'login',
    'logout', 'post', 'pricing', 'privacy', 'profile', 'settings', 'signup', 'sosial', 'support',
    'team', 'terms', 'www', 'mail', 'status', 'about', 'features', 'resources', 'answers', 'official', 'go'
  ]) then
    raise exception 'handle_reserved: that name is reserved' using errcode = 'check_violation';
  end if;
  -- A premium handle (p194) only for the workspace that bought it.
  if tg_op = 'INSERT' then
    v_renamed := true;
  else
    v_renamed := new.handle is distinct from old.handle;
  end if;
  if v_renamed and exists (
    select 1 from public.premium_handles h
    where h.handle = new.handle and not (h.status = 'sold' and h.sold_to = new.workspace_id)
  ) then
    raise exception 'handle_premium: that handle is for sale' using errcode = 'check_violation';
  end if;
  if public.workspace_plan(new.workspace_id) = 'free' then
    new.show_branding := true;
  end if;
  if new.avatar_media_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.avatar_media_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.profile -> 'cover' ->> 'media_id' is not null and not exists (
    select 1 from public.media_assets m
    where m.id::text = new.profile -> 'cover' ->> 'media_id' and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  return new;
end $$;


--
-- Name: link_page_doc(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_doc(p_page_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  select jsonb_build_object(
    'v', 4,
    'page', jsonb_build_object(
      'title', p.title, 'bio', p.bio, 'avatar_media_id', p.avatar_media_id, 'theme', p.theme,
      'appearance', p.appearance, 'show_latest_posts', p.show_latest_posts, 'layout', p.layout,
      'profile', p.profile
    ),
    'blocks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id, 'position', b.position, 'kind', b.kind, 'title', b.title, 'subtitle', b.subtitle,
        'url', b.url, 'price', b.price, 'media_id', b.media_id, 'media2_id', b.media2_id,
        'data', b.data, 'visible', b.visible, 'layout', b.layout, 'style', b.style
      ) order by b.position, b.created_at)
      from public.link_blocks b
      where b.page_id = p.id and b.deleted_at is null
    ), '[]'::jsonb)
  )
  from public.link_pages p
  where p.id = p_page_id;
$$;


--
-- Name: link_page_first_release(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_first_release() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.link_page_releases (page_id, workspace_id, version, doc, published_by)
  values (new.id, new.workspace_id, 1, public.link_page_doc(new.id), new.created_by)
  on conflict (page_id, version) do nothing;
  return new;
end $$;


--
-- Name: link_page_identities(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_identities(p_page_id uuid) RETURNS TABLE(provider text, username text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select i.provider, i.username
  from public.link_pages p
  join public.channel_identities i on i.workspace_id = p.workspace_id
  join public.connected_channels c on c.id = i.channel_id and c.workspace_id = p.workspace_id
  where p.id = p_page_id
    and p.published
    and public.workspace_plan(p.workspace_id) <> 'free'
    and c.status = 'connected'
    and i.checked_at > now() - interval '45 days'
  order by i.provider, i.username;
$$;


--
-- Name: link_page_load_release(uuid, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_load_release(p_page_id uuid, p_version integer) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
  v_doc jsonb;
  v_page jsonb;
begin
  select workspace_id into v_ws from public.link_pages where id = p_page_id;
  if v_ws is null or not public.is_workspace_member(v_ws) then
    raise exception 'page_not_found' using errcode = 'check_violation';
  end if;
  select doc into v_doc from public.link_page_releases where page_id = p_page_id and version = p_version;
  if v_doc is null then
    raise exception 'release_not_found' using errcode = 'check_violation';
  end if;
  if (v_doc ->> 'v')::int not in (1, 2, 3, 4) then
    raise exception 'release_version_unsupported' using errcode = 'check_violation';
  end if;
  v_page := v_doc -> 'page';

  -- A release may hold more layers than the editor allows now (p197).
  perform set_config('sosial.link_release', 'on', true);

  update public.link_pages set
    title = coalesce(v_page ->> 'title', ''),
    bio = coalesce(v_page ->> 'bio', ''),
    avatar_media_id = nullif(v_page ->> 'avatar_media_id', '')::uuid,
    theme = coalesce(v_page ->> 'theme', 'light'),
    appearance = coalesce(v_page -> 'appearance', '{}'::jsonb),
    show_latest_posts = coalesce((v_page ->> 'show_latest_posts')::boolean, false),
    -- A v1 release has no layout: the single column.
    layout = coalesce(v_page -> 'layout', '{}'::jsonb),
    -- Before v4 there was no profile: the plain header.
    profile = coalesce(v_page -> 'profile', '{}'::jsonb)
  where id = p_page_id;

  -- Blocks the release doesn't have: marked deleted (purged on publish).
  update public.link_blocks set deleted_at = now()
  where page_id = p_page_id and deleted_at is null
    and id not in (select (b ->> 'id')::uuid from jsonb_array_elements(v_doc -> 'blocks') b);

  insert into public.link_blocks (id, page_id, workspace_id, position, kind, title, subtitle, url, price, media_id, media2_id, data, visible, layout, style, deleted_at)
  select (b ->> 'id')::uuid, p_page_id, v_ws, (b ->> 'position')::int, b ->> 'kind', coalesce(b ->> 'title', ''),
         coalesce(b ->> 'subtitle', ''), b ->> 'url', coalesce(b ->> 'price', ''),
         nullif(b ->> 'media_id', '')::uuid, nullif(b ->> 'media2_id', '')::uuid,
         coalesce(b -> 'data', '{}'::jsonb), coalesce((b ->> 'visible')::boolean, true),
         coalesce(b -> 'layout', '{}'::jsonb), coalesce(b -> 'style', '{}'::jsonb), null
  from jsonb_array_elements(v_doc -> 'blocks') b
  on conflict (id) do update set
    position = excluded.position, kind = excluded.kind, title = excluded.title, subtitle = excluded.subtitle,
    url = excluded.url, price = excluded.price, media_id = excluded.media_id, media2_id = excluded.media2_id,
    data = excluded.data, visible = excluded.visible, layout = excluded.layout, style = excluded.style, deleted_at = null;

  perform set_config('sosial.link_release', 'off', true);
end $$;


--
-- Name: link_page_prune_releases(integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_prune_releases(p_keep integer DEFAULT 50) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with gone as (
    delete from public.link_page_releases r
    using (select page_id, max(version) as newest from public.link_page_releases group by page_id) m
    where r.page_id = m.page_id and r.version <= m.newest - greatest(p_keep, 1)
    returning 1
  )
  select count(*)::integer from gone;
$$;


--
-- Name: link_page_publish(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_publish(p_page_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
  v_next integer;
begin
  select workspace_id into v_ws from public.link_pages where id = p_page_id;
  if v_ws is null or not public.is_workspace_member(v_ws) then
    raise exception 'page_not_found' using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(hashtext('link_page_publish:' || p_page_id::text));
  select coalesce(max(version), 0) + 1 into v_next from public.link_page_releases where page_id = p_page_id;
  insert into public.link_page_releases (page_id, workspace_id, version, doc, published_by)
  values (p_page_id, v_ws, v_next, public.link_page_doc(p_page_id), auth.uid());
  delete from public.link_blocks where page_id = p_page_id and deleted_at is not null;
  return v_next;
end $$;


--
-- Name: link_page_stats(uuid, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_page_stats(p_page_id uuid, p_days integer) RETURNS TABLE(views bigint, clicks bigint, block_id uuid, block_clicks bigint, day date, day_views bigint, day_clicks bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  with ev as (
    select * from public.link_events
    where page_id = p_page_id and created_at > now() - make_interval(days => greatest(1, least(p_days, 366)))
  )
  select (select count(*) from ev where kind = 'view'), (select count(*) from ev where kind = 'click'),
         null::uuid, null::bigint, null::date, null::bigint, null::bigint
  union all
  select null, null, block_id, count(*), null, null, null from ev where kind = 'click' and block_id is not null group by block_id
  union all
  select null, null, null, null, created_at::date,
         count(*) filter (where kind = 'view'), count(*) filter (where kind = 'click')
  from ev group by created_at::date;
$$;


--
-- Name: link_stats_rollup(date); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_stats_rollup(p_day date) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  delete from public.link_stats_daily where day = p_day;
  delete from public.link_stats_dims where day = p_day;

  insert into public.link_stats_daily (page_id, workspace_id, day, views, visitors, clicks)
  select page_id, workspace_id, p_day,
         count(*) filter (where kind = 'view'),
         count(distinct visitor) filter (where kind = 'view'),
         count(*) filter (where kind = 'click')
  from public.link_events
  where created_at >= p_day and created_at < p_day + 1
  group by page_id, workspace_id;

  insert into public.link_stats_dims (page_id, workspace_id, day, dim, key, views, clicks)
  select page_id, workspace_id, p_day, dim, key, sum(views), sum(clicks) from (
    -- Where visits came from (a click's referrer is the page itself, so views only).
    select page_id, workspace_id, 'referrer' as dim, referrer as key, count(*) as views, 0::bigint as clicks
      from public.link_events where created_at >= p_day and created_at < p_day + 1 and kind = 'view' and referrer is not null
      group by page_id, workspace_id, referrer
    union all
    select page_id, workspace_id, 'country', country, count(*) filter (where kind = 'view'), count(*) filter (where kind = 'click')
      from public.link_events where created_at >= p_day and created_at < p_day + 1 and country is not null
      group by page_id, workspace_id, country
    union all
    select page_id, workspace_id, 'device', device, count(*) filter (where kind = 'view'), count(*) filter (where kind = 'click')
      from public.link_events where created_at >= p_day and created_at < p_day + 1 and device is not null
      group by page_id, workspace_id, device
    union all
    select page_id, workspace_id, 'block', block_id::text, 0, count(*)
      from public.link_events where created_at >= p_day and created_at < p_day + 1 and kind = 'click' and block_id is not null
      group by page_id, workspace_id, block_id
    union all
    select page_id, workspace_id, 'item', block_id::text || ':' || item, 0, count(*)
      from public.link_events where created_at >= p_day and created_at < p_day + 1 and kind = 'click' and block_id is not null and item is not null
      group by page_id, workspace_id, block_id, item
  ) d
  group by page_id, workspace_id, dim, key;
end $$;


--
-- Name: link_template_check(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_template_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if new.author_handle is not null and not exists (
    select 1 from public.link_pages p where p.handle = new.author_handle and p.workspace_id = new.workspace_id
  ) then
    raise exception 'author_mismatch: that page isn''t in this workspace' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.link_templates where workspace_id = new.workspace_id) >= 20 then
    raise exception 'template_limit: a workspace can share up to 20 templates' using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end $$;


--
-- Name: link_template_moderate(uuid, text, boolean); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_template_moderate(p_id uuid, p_status text, p_featured boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = 'check_violation';
  end if;
  update public.link_templates
  set status = coalesce(p_status, status), featured = coalesce(p_featured, featured)
  where id = p_id;
end $$;


--
-- Name: link_template_used(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_template_used(p_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  update public.link_templates set uses = uses + 1 where id = p_id and status = 'published';
$$;


--
-- Name: link_templates; Type: TABLE; Schema: public
--

CREATE TABLE public.link_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid DEFAULT auth.uid(),
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    author_handle text,
    doc jsonb NOT NULL,
    status text DEFAULT 'published'::text NOT NULL,
    featured boolean DEFAULT false NOT NULL,
    uses integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT link_templates_description_check CHECK ((char_length(description) <= 200)),
    CONSTRAINT link_templates_doc_check CHECK (((jsonb_typeof(doc) = 'object'::text) AND (pg_column_size(doc) <= 6144) AND (NOT jsonb_path_exists(doc, 'strict $.**."media_id"'::jsonpath)))),
    CONSTRAINT link_templates_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 60))),
    CONSTRAINT link_templates_status_check CHECK ((status = ANY (ARRAY['published'::text, 'hidden'::text]))),
    CONSTRAINT link_templates_uses_check CHECK ((uses >= 0))
);


--
-- Name: link_templates_admin(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.link_templates_admin() RETURNS SETOF public.link_templates
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = 'check_violation';
  end if;
  return query select * from public.link_templates order by featured desc, created_at desc;
end $$;


--
-- Name: mark_target_failed(uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.mark_target_failed(target_id uuid, err text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  post uuid;
begin
  update post_targets
  set status = 'failed', last_error = err,
      attempts = attempts + 1, updated_at = now()
  where id = target_id
  returning post_id into post;
  if post is not null then
    perform rollup_post_status(post);
  end if;
end $$;


--
-- Name: mark_target_progress(uuid, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.mark_target_progress(target_id uuid, remote_id text, remote_url text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update post_targets
  set remote_id = mark_target_progress.remote_id,
      remote_url = coalesce(nullif(mark_target_progress.remote_url, ''), remote_url),
      updated_at = now()
  where id = target_id
    and status in ('queued', 'publishing')
    and coalesce(remote_id, '') = '';
end $$;


--
-- Name: mark_target_sent(uuid, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.mark_target_sent(target_id uuid, remote_id text, remote_url text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  post uuid;
begin
  update post_targets
  set status = 'sent', remote_id = mark_target_sent.remote_id,
      remote_url = mark_target_sent.remote_url,
      sent_at = now(), attempts = attempts + 1, last_error = null,
      updated_at = now()
  where id = target_id
  returning post_id into post;
  if post is not null then
    perform rollup_post_status(post);
  end if;
end $$;


--
-- Name: notif_admins(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_admins(p_ws uuid) RETURNS TABLE(user_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select user_id from public.workspace_members
  where workspace_id = p_ws and status = 'active' and role in ('owner', 'admin');
$$;


--
-- Name: notif_insert(uuid, uuid, text, text, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_insert(p_ws uuid, p_user uuid, p_kind text, p_title text, p_body text, p_href text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  insert into public.notifications (workspace_id, user_id, kind, title, body, href)
  values (p_ws, p_user, p_kind, p_title, p_body, p_href);
$$;


--
-- Name: notif_on_accept_invite(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_accept_invite() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid := new.workspace_id;
  v_uid uuid := new.user_id;
  v_name text;
  v_wsname text;
  v_admin uuid;
begin
  select coalesce(nullif(full_name, ''), split_part(email, '@', 1), 'A teammate')
    into v_name
    from public.profiles where id = v_uid;
  select name into v_wsname from public.workspaces where id = v_ws;
  if v_wsname is null then v_wsname := 'the workspace'; end if;

  perform public.notif_insert(
    v_ws, v_uid, 'member_joined',
    'Welcome to ' || v_wsname,
    'Your workspace is ready, connect channels or create your first post.',
    '/dashboard'
  );
  for v_admin in
    select user_id from public.notif_admins(v_ws) where user_id <> v_uid
  loop
    perform public.notif_insert(
      v_ws, v_admin, 'member_joined',
      v_name || ' joined ' || v_wsname,
      'They can now be assigned roles and channels in Team.',
      '/team'
    );
  end loop;
  return null;
end;
$$;


--
-- Name: notif_on_approval_decided(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_approval_decided() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid := new.workspace_id;
  v_by uuid;
  v_title text;
begin
  if new.status = 'pending' or new.status is not distinct from old.status then
    return null;
  end if;
  select created_by into v_by from public.posts where id = new.post_id;
  if v_by is null then return null; end if;
  select coalesce(nullif(title, ''), left(body, 60)) into v_title from public.posts where id = new.post_id;

  if new.status = 'approved' then
    perform public.notif_insert(
      v_ws, v_by, 'approval_approved',
      'Your post was approved',
      '“' || coalesce(v_title, 'Untitled') || '” is queued for publishing.',
      '/post?filter=queue'
    );
  elsif new.status = 'changes_requested' then
    perform public.notif_insert(
      v_ws, v_by, 'approval_changes',
      'Changes requested on your post',
      coalesce(new.comment, 'Open the post to see what to change.')
      || ', “' || coalesce(v_title, 'Untitled') || '”',
      '/post?filter=drafts'
    );
  end if;
  return null;
end;
$$;


--
-- Name: notif_on_approval_open(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_approval_open() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid := new.workspace_id;
  v_by uuid;
  v_title text;
  v_admin uuid;
begin
  select created_by into v_by from public.posts where id = new.post_id;
  select coalesce(nullif(title, ''), left(body, 60)) into v_title from public.posts where id = new.post_id;

  for v_admin in
    select user_id from public.notif_admins(v_ws) where user_id <> v_by
  loop
    perform public.notif_insert(
      v_ws, v_admin, 'approval_requested',
      'Post needs your approval',
      'From ' || coalesce((select split_part(email, '@', 1) from public.profiles where id = v_by), 'a member')
        || ': "' || coalesce(v_title, 'Untitled') || '"',
      '/post?filter=approvals'
    );
  end loop;
  return null;
end;
$$;


--
-- Name: notif_on_member_removed(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_member_removed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_wsname text;
  v_name text;
  v_admin uuid;
begin
  select name into v_wsname from public.workspaces where id = old.workspace_id;

  perform public.notif_insert(
    old.workspace_id, old.user_id, 'member_removed',
    'You were removed from ' || coalesce(v_wsname, 'a workspace'),
    'Your channels there are no longer reachable from your account.',
    null
  );

  select coalesce(nullif(full_name, ''), split_part(email, '@', 1), 'A teammate')
    into v_name
    from public.profiles where id = old.user_id;
  for v_admin in
    select user_id from public.notif_admins(old.workspace_id) where user_id <> old.user_id
  loop
    perform public.notif_insert(
      old.workspace_id, v_admin, 'member_left',
      v_name || ' left ' || coalesce(v_wsname, 'the workspace'),
      'Their channels were unassigned. Review Team settings when ready.',
      '/team'
    );
  end loop;
  return null;
end;
$$;


--
-- Name: notif_on_role_change(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_role_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_wsname text;
begin
  select name into v_wsname from public.workspaces where id = new.workspace_id;
  perform public.notif_insert(
    new.workspace_id, new.user_id, 'role_changed',
    'You are now ' || new.role || ' in ' || coalesce(v_wsname, 'the workspace'),
    'Roles control which channels and approvals you can access.',
    '/team'
  );
  return null;
end;
$$;


--
-- Name: notif_on_target_status(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_on_target_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid; v_by uuid; v_title text; v_label text; v_existing uuid;
begin
  if new.status not in ('sent','failed') or new.status is not distinct from old.status then
    return null;
  end if;
  select workspace_id, created_by into v_ws, v_by from public.posts where id = new.post_id;
  if v_ws is null or v_by is null then return null; end if;
  select coalesce(nullif(title,''), left(body,60)) into v_title from public.posts where id = new.post_id;
  select coalesce(
    nullif(public.notif_provider_label(new.provider::text), '')
      || case when coalesce(c.handle,'') <> '' then ' @' || ltrim(c.handle,'@') else '' end,
    new.provider::text)
  into v_label
  from public.connected_channels c where c.id = new.channel_id;
  if new.status = 'sent' then
    select id into v_existing from public.notifications
    where workspace_id = v_ws and user_id = v_by and kind='target_sent' and post_id = new.post_id
    order by created_at desc limit 1;
    if v_existing is not null then
      update public.notifications
        set title = title || ', ' || coalesce(v_label, new.provider::text), read_at = null
        where id = v_existing;
    else
      insert into public.notifications (workspace_id,user_id,kind,post_id,title,body,href)
      values (v_ws, v_by, 'target_sent', new.post_id,
        'Published to ' || coalesce(v_label, new.provider::text),
        coalesce(v_title,'Untitled') || ' is live.', '/post?filter=sent');
    end if;
  else
    insert into public.notifications (workspace_id,user_id,kind,post_id,title,body,href)
    values (v_ws, v_by, 'target_failed', new.post_id,
      'Could not publish to ' || coalesce(v_label, new.provider::text),
      coalesce(left(new.last_error,200),'Open the post to retry.'), '/post?filter=failed');
  end if;
  return null;
end;
$$;


--
-- Name: notif_provider_label(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_provider_label(p text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select case p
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
    else initcap(p)
  end;
$$;


--
-- Name: notif_queue_push(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notif_queue_push() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_delay interval;
begin
  if not exists (select 1 from public.push_tokens where user_id = new.user_id) then
    return null;
  end if;
  v_delay := case new.kind
    when 'target_sent' then interval '45 seconds'
    when 'target_failed' then interval '25 seconds'
    else interval '0 seconds'
  end;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'push_user',
    jsonb_build_object(
      'user_id', new.user_id,
      'kind', new.kind,
      'post_id', new.post_id,
      'notification_id', new.id
    ),
    now() + v_delay,
    'push_user:' || new.kind || ':' || coalesce(new.post_id::text, new.id::text) || ':' ||
      (extract(epoch from now())::bigint / 600)::text
  )
  on conflict (idempotency_key) do nothing;
  return null;
end;
$$;


--
-- Name: notify_channel_expired(uuid, uuid, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notify_channel_expired(p_workspace_id uuid, p_channel_id uuid, p_provider text, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_admin_id uuid;
begin
  -- One row per channel per day (UTC): re-alerts daily while dead, not hourly.
  if exists (
    select 1 from public.notifications
    where kind = 'channel_expired'
      and href = '/channels?expired=' || p_channel_id::text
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
        else initcap(p_provider)
      end) || ' needs reconnecting',
      coalesce(nullif(p_reason, ''), 'The connection expired, scheduled posts to this channel will fail until you reconnect it.'),
      '/channels?expired=' || p_channel_id::text
    );
  end loop;
end;
$$;


--
-- Name: notify_on_platform_comment(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.notify_on_platform_comment() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  m record;
begin
  for m in
    select user_id from public.workspace_members
    where workspace_id = new.workspace_id and status = 'active'
  loop
    insert into public.notifications
      (workspace_id, user_id, kind, title, body, href)
    values
      (new.workspace_id, m.user_id, 'comment',
       coalesce('New comment from ' || nullif(new.author, ''), 'New comment'),
       left(new.message, 200),
       '/community');
  end loop;
  return null;
end;
$$;


--
-- Name: owner_plan(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.owner_plan(p_owner_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select case when public.is_self_hosted() then 'ultimate' else coalesce((
    select s.plan
    from public.subscriptions s
    join public.workspaces w on w.id = s.workspace_id
    where w.owner_id = p_owner_id
      and s.plan <> 'free'
      and (
        (s.status in ('active', 'trialing', 'past_due')
          and (s.current_period_end is null or s.current_period_end > now()))
        or (s.plan = 'ultimate' and s.status = 'lifetime')
      )
    order by case s.plan
      when 'ultimate' then 4 when 'business' then 3
      when 'team' then 2 when 'solo' then 1 else 0 end desc
    limit 1
  ), 'free') end;
$$;


--
-- Name: posting_insights(uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.posting_insights(p_workspace uuid, p_tz text DEFAULT 'UTC'::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  tz text := case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  today date;
  heat jsonb;
  cur int := 0;
  best int := 0;
  a30 int := 0;
  p30 int := 0;
  my_score int := 0;
  pop int := 0;
  below int := 0;
  pct int := null;
begin
  if not is_workspace_member(p_workspace) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  today := (now() at time zone tz)::date;

  with pts as (
    select ps.channel_id, p.sent_at as at,
           coalesce(ps.views, (ps.likes + ps.comments + ps.shares + ps.saves + ps.clicks)::bigint)::numeric as score
      from post_stats ps
      join posts p on p.id = ps.post_id
     where ps.workspace_id = p_workspace
       and p.sent_at >= now() - interval '180 days'
    union all
    select cp.channel_id, cp.posted_at,
           coalesce(cp.views, (cp.likes + cp.comments + cp.shares + cp.saves + cp.clicks)::bigint)::numeric
      from channel_posts cp
     where cp.workspace_id = p_workspace
       and cp.post_target_id is null
       and cp.posted_at >= now() - interval '180 days'
  ),
  local as (
    select channel_id,
           extract(dow from at at time zone tz)::int as d,
           extract(hour from at at time zone tz)::int as h,
           score
      from pts
  ),
  per_channel as (
    select channel_id as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local group by channel_id, d, h
  ),
  overall as (
    select null::uuid as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local group by d, h
  )
  select coalesce(jsonb_agg(jsonb_build_object('c', c, 'd', d, 'h', h, 'a', a, 'n', n)), '[]'::jsonb)
    into heat
    from (select * from overall union all select * from per_channel) x;

  with days as (
    select distinct (sent_at at time zone tz)::date as d
      from posts
     where workspace_id = p_workspace and status in ('sent', 'partial') and sent_at is not null
  ),
  g as (select d, d - (row_number() over (order by d))::int as grp from days),
  islands as (select count(*)::int as n, max(d) as last_d from g group by grp)
  select coalesce(max(n), 0), coalesce(max(n) filter (where last_d >= today - 1), 0)
    into best, cur
    from islands;

  with w as (
    select workspace_id,
           count(distinct (sent_at at time zone 'UTC')::date)::int as ad,
           count(*)::int as np
      from posts
     where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
     group by workspace_id
  ),
  s as (select workspace_id, ad, np, ad * 10 + least(np, 60) as score from w)
  select coalesce(max(score) filter (where workspace_id = p_workspace), 0),
         coalesce(max(ad) filter (where workspace_id = p_workspace), 0),
         coalesce(max(np) filter (where workspace_id = p_workspace), 0),
         count(*)::int
    into my_score, a30, p30, pop
    from s;

  select count(*)::int into below
    from (
      select ad * 10 + least(np, 60) as score
        from (
          select count(distinct (sent_at at time zone 'UTC')::date)::int as ad, count(*)::int as np
            from posts
           where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
           group by workspace_id
        ) t
    ) u
   where score < my_score;

  if my_score > 0 and pop > 0 then
    pct := round(100.0 * below / pop)::int;
  elsif my_score = 0 then
    pct := 0;
  end if;

  return jsonb_build_object(
    'cells', heat,
    'streak', cur,
    'bestStreak', best,
    'activeDays30', a30,
    'posts30', p30,
    'score', my_score,
    'percentile', pct,
    'population', pop,
    'tz', tz
  );
end $$;


--
-- Name: premium_handle_attach(text, uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_attach(p_handle text, p_workspace uuid, p_session text) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with u as (
    update public.premium_handles set checkout_session_id = p_session, updated_at = now()
    where handle = lower(p_handle) and status = 'held' and held_by = p_workspace
    returning 1
  ) select exists (select 1 from u);
$$;


--
-- Name: premium_handle_complete(text, text, uuid, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_complete(p_session text, p_handle text, p_workspace uuid, p_page uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update public.premium_handles
  set status = 'sold', sold_to = p_workspace, sold_at = now(), held_by = null, held_until = null, updated_at = now()
  where handle = lower(p_handle) and status = 'held' and held_by = p_workspace and checkout_session_id = p_session;
  if not found then
    return exists (select 1 from public.premium_handles where handle = lower(p_handle) and status = 'sold' and sold_to = p_workspace);
  end if;
  -- Move the page over; if that fails (the page is gone), the handle is still theirs to use.
  begin
    update public.link_pages set handle = lower(p_handle) where id = p_page and workspace_id = p_workspace;
  exception when others then
    null;
  end;
  return true;
end $$;


--
-- Name: premium_handle_hold(text, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_hold(p_handle text, p_workspace uuid) RETURNS TABLE(handle text, price_cents integer, currency text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  update public.premium_handles h
  set status = 'held', held_by = p_workspace, held_until = now() + interval '40 minutes',
      checkout_session_id = null, updated_at = now()
  where h.handle = lower(p_handle)
    and (h.status = 'available' or (h.status = 'held' and (h.held_until <= now() or h.held_by = p_workspace)))
  returning h.handle, h.price_cents, h.currency;
$$;


--
-- Name: premium_handle_info(text, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_info(p_handle text, p_workspace uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  h public.premium_handles;
begin
  if not public.is_workspace_member(p_workspace) then
    raise exception 'not_a_member' using errcode = 'check_violation';
  end if;
  select * into h from public.premium_handles where handle = lower(p_handle);
  if not found then return null; end if;
  return jsonb_build_object(
    'handle', h.handle, 'price_cents', h.price_cents, 'currency', h.currency,
    'state', case
      when h.status = 'sold' and h.sold_to = p_workspace then 'yours'
      when h.status = 'sold' then 'sold'
      when h.status = 'held' and h.held_until > now() and h.held_by is distinct from p_workspace then 'held'
      else 'available'
    end
  );
end $$;


--
-- Name: premium_handle_release(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_release(p_session text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  update public.premium_handles
  set status = 'available', held_by = null, held_until = null, checkout_session_id = null, updated_at = now()
  where checkout_session_id = p_session and status = 'held';
$$;


--
-- Name: premium_handle_set(text, integer, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_set(p_handle text, p_price_cents integer, p_currency text, p_note text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_handle text := lower(trim(p_handle));
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.link_pages where handle = v_handle) then
    raise exception 'handle_in_use: a page already uses that handle' using errcode = 'check_violation';
  end if;
  insert into public.premium_handles (handle, price_cents, currency, note)
  values (v_handle, p_price_cents, lower(p_currency), coalesce(p_note, ''))
  on conflict (handle) do update
    set price_cents = excluded.price_cents, currency = excluded.currency, note = excluded.note, updated_at = now()
    where public.premium_handles.status = 'available';
  if not found then
    raise exception 'handle_busy: that handle is sold or being bought' using errcode = 'check_violation';
  end if;
end $$;


--
-- Name: premium_handle_withdraw(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handle_withdraw(p_handle text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = 'check_violation';
  end if;
  delete from public.premium_handles where handle = lower(p_handle) and status = 'available';
  if not found then
    raise exception 'handle_busy: that handle is sold or being bought' using errcode = 'check_violation';
  end if;
end $$;


--
-- Name: premium_handles; Type: TABLE; Schema: public
--

CREATE TABLE public.premium_handles (
    handle text NOT NULL,
    price_cents integer NOT NULL,
    currency text DEFAULT 'usd'::text NOT NULL,
    status text DEFAULT 'available'::text NOT NULL,
    held_by uuid,
    held_until timestamp with time zone,
    checkout_session_id text,
    sold_to uuid,
    sold_at timestamp with time zone,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT premium_handles_currency_check CHECK ((currency ~ '^[a-z]{3}$'::text)),
    CONSTRAINT premium_handles_handle_check CHECK ((handle ~ '^[a-z0-9][a-z0-9_.]{1,28}[a-z0-9_]$'::text)),
    CONSTRAINT premium_handles_note_check CHECK ((char_length(note) <= 300)),
    CONSTRAINT premium_handles_price_cents_check CHECK (((price_cents >= 100) AND (price_cents <= 100000000))),
    CONSTRAINT premium_handles_status_check CHECK ((status = ANY (ARRAY['available'::text, 'held'::text, 'sold'::text])))
);


--
-- Name: premium_handles_admin(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.premium_handles_admin() RETURNS SETOF public.premium_handles
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if not public.is_app_admin() then
    raise exception 'not_admin' using errcode = 'check_violation';
  end if;
  return query select * from public.premium_handles order by status, handle;
end $$;


--
-- Name: provider_daily_limit(public.provider_key); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.provider_daily_limit(p_provider public.provider_key) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(
    (select max_per_24h from public.provider_daily_limits where provider = p_provider),
    100
  );
$$;


--
-- Name: prune_job_history(integer, integer); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.prune_job_history(p_job_days integer DEFAULT 30, p_cron_days integer DEFAULT 7) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'cron'
    AS $$
begin
  -- Terminal states only: a job waiting to retry is 'queued' and must survive.
  delete from public.job_queue
  where status in ('done', 'dead')
    and updated_at < now() - make_interval(days => greatest(p_job_days, 1));

  -- pg_cron's run log; safe to trim, the schedules live in cron.job.
  delete from cron.job_run_details
  where end_time < now() - make_interval(days => greatest(p_cron_days, 1));
end $$;


--
-- Name: purge_channel_data(uuid, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.purge_channel_data(p_channel uuid, p_workspace uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_ws uuid;
  v_post_ids uuid[];
  v_media_ids uuid[];
  v_jobs integer := 0;
  v_secrets integer := 0;
  v_sec uuid;
  v_counts jsonb;
begin
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then
    return jsonb_build_object('removed', false);
  end if;
  -- The edge function already checked membership; this guards a mismatch
  -- between the id and the workspace claimed for it.
  if v_ws <> p_workspace then
    raise exception 'channel_workspace_mismatch' using errcode = '42501';
  end if;

  v_counts := public.channel_purge_counts(p_channel);

  -- Posts reachable through this channel's destinations, and the media those
  -- posts carry -- captured before the delete cascades eat the link rows.
  select coalesce(array_agg(distinct post_id), '{}'::uuid[])
    into v_post_ids
    from public.post_targets
   where channel_id = p_channel;

  select coalesce(array_agg(distinct media_id), '{}'::uuid[])
    into v_media_ids
    from public.post_media
   where post_id = any(v_post_ids);

  -- 1. Queue rows that point at anything about to disappear: channel crons and
  --    refreshes, analytics, inbox/comment syncs, sends and replies.
  delete from public.job_queue
   where payload->>'channel_id' = p_channel::text
      or payload->>'post_target_id' in (
        select id::text from public.post_targets where channel_id = p_channel
      )
      or payload->>'conversation_id' in (
        select id::text from public.conversations where channel_id = p_channel
      )
      or payload->>'comment_id' in (
        select id::text from public.comments where channel_id = p_channel
      );
  get diagnostics v_jobs = row_count;

  -- 2. Vault secrets. channel_tokens cascades off the channel row, but the
  --    secrets live outside it, so collect their ids before the row is gone.
  for v_sec in
    select access_token_secret_id as id from public.channel_tokens
     where channel_id = p_channel and access_token_secret_id is not null
    union all
    select refresh_token_secret_id from public.channel_tokens
     where channel_id = p_channel and refresh_token_secret_id is not null
  loop
    perform public.vault_delete_secret(v_sec);
    v_secrets := v_secrets + 1;
  end loop;

  -- 3. platform_comments only NULLs its channel_id on cascade, which would
  --    leave orphan rows behind -- remove them explicitly.
  delete from public.platform_comments where channel_id = p_channel;

  -- 4. Destinations (post_stats and platform_comments cascade from here).
  --    Deleting targets directly never enqueues a remote delete, so the real
  --    posts stay live on the platform.
  delete from public.post_targets where channel_id = p_channel;

  -- 5. Posts this channel was the last destination for. Their media stays: the
  --    post-delete trigger enqueues cleanup_media, cancelled in step 6.
  delete from public.posts p
   where p.id = any(v_post_ids)
     and not exists (select 1 from public.post_targets t where t.post_id = p.id);

  -- 6. Cancel the media sweeps step 5 just enqueued so the library keeps its
  --    files. Same transaction, so the worker never sees these jobs.
  delete from public.job_queue
   where kind = 'cleanup_media'
     and idempotency_key in (
       select 'cleanup_media:' || m::text from unnest(v_media_ids) as m
     );

  -- 7. The channel row. channel_messages, channel_stats, channel_stats_history,
  --    channel_tokens, comment_posts, comments, conversations (with their
  --    messages) and member_account_grants all cascade from here.
  delete from public.connected_channels where id = p_channel;

  return v_counts || jsonb_build_object(
    'removed', true,
    'jobs', v_jobs,
    'secrets', v_secrets
  );
end $$;


--
-- Name: purge_dead_channel_inbox(interval); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.purge_dead_channel_inbox(p_grace interval DEFAULT '7 days'::interval) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ids uuid[];
begin
  select coalesce(array_agg(id), '{}') into v_ids
    from public.connected_channels
   where status <> 'connected'
     and dead_since is not null
     and dead_since < now() - p_grace;
  if cardinality(v_ids) = 0 then
    return 0;
  end if;

  delete from public.auto_reply_events where channel_id = any(v_ids);
  delete from public.comments          where channel_id = any(v_ids);
  delete from public.comment_posts     where channel_id = any(v_ids);
  delete from public.conversations     where channel_id = any(v_ids);  -- messages cascade
  delete from public.channel_messages  where channel_id = any(v_ids);
  delete from public.platform_comments where channel_id = any(v_ids);
  -- Start the next sync from scratch if the channel comes back.
  update public.connected_channels set comments_cursor = null where id = any(v_ids);

  return cardinality(v_ids);
end $$;


--
-- Name: purge_expired_media(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.purge_expired_media() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer;
begin
  delete from media_assets
   where expires_at is not null and expires_at < now() and status <> 'ready';
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: purge_unconfirmed_signups(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.purge_unconfirmed_signups() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n int;
begin
  with gone as (
    delete from auth.users u
     where u.email_confirmed_at is null
       and u.last_sign_in_at is null
       and u.created_at < now() - interval '3 days'
       and coalesce(u.raw_app_meta_data ->> 'provider', 'email') = 'email'
    returning 1
  )
  select count(*) into n from gone;
  delete from public.signup_rejections where at < now() - interval '90 days';
  return n;
end;
$$;


--
-- Name: reclaim_stale_jobs(interval); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.reclaim_stale_jobs(p_older_than interval DEFAULT '00:15:00'::interval) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
  m integer := 0;
begin
  -- Exhausted: give up (complete_job already terminalised its publish target
  -- when it went dead; this is the crash-before-complete path).
  update job_queue
  set status = 'dead',
      last_error = coalesce(last_error, 'worker vanished mid-job'),
      locked_at = null, locked_by = null, updated_at = now()
  where status = 'running'
    and locked_at is not null
    and locked_at < now() - p_older_than
    and attempts >= max_attempts;
  get diagnostics n = row_count;

  -- Everything else: put it back so a live worker picks it up again.
  update job_queue
  set status = 'queued', run_at = now(),
      locked_at = null, locked_by = null, updated_at = now()
  where status = 'running'
    and locked_at is not null
    and locked_at < now() - p_older_than;
  get diagnostics m = row_count;

  return n + m;
end $$;


--
-- Name: release_token_refresh(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.release_token_refresh(p_channel_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  update channel_tokens set refresh_lock_until = null where channel_id = p_channel_id;
$$;


--
-- Name: remove_member(uuid, uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.remove_member(p_workspace_id uuid, p_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_caller team_role;
  v_target team_role;
  v_owner uuid;
begin
  select owner_id into v_owner from workspaces where id = p_workspace_id;
  if v_owner is null then
    raise exception 'Workspace not found.';
  end if;
  if p_user_id = v_owner then
    raise exception 'The workspace owner cannot be removed.';
  end if;
  v_caller := workspace_role(p_workspace_id);
  if not (v_caller in ('owner', 'admin') or v_owner = auth.uid()) then
    raise exception 'Only owners and admins can remove members.';
  end if;
  select role into v_target from workspace_members
   where workspace_id = p_workspace_id and user_id = p_user_id and status = 'active';
  if v_caller = 'admin' and v_target in ('owner', 'admin') then
    raise exception 'Admins can only remove members.';
  end if;
  update workspace_members set status = 'removed'
   where workspace_id = p_workspace_id and user_id = p_user_id and status = 'active';
end $$;


--
-- Name: report_message_after_insert(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.report_message_after_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  r public.reports%rowtype;
begin
  select * into r from public.reports where id = new.report_id;
  if not found then
    return null;
  end if;

  if new.author = 'support' then
    update public.reports
       set status = case when status = 'open' then 'triaged' else status end,
           updated_at = now()
     where id = new.report_id;
    -- The bell and, through notif_push, the phone. A ticket whose workspace was
    -- deleted has no bell to write to; the reply still shows in the thread.
    if r.workspace_id is not null then
      insert into public.notifications (workspace_id, user_id, kind, title, body, href)
      values (r.workspace_id, r.user_id, 'ticket_reply', 'Sosial support replied', left(new.body, 140), '/account');
    end if;
  else
    update public.reports
       set status = case when status = 'triaged' then 'open' else status end,
           updated_at = now()
     where id = new.report_id;
  end if;
  return null;
end $$;


--
-- Name: report_message_before_insert(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.report_message_before_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if new.author = 'user' and (
    select count(*) from public.report_messages
     where report_id = new.report_id and author = 'user' and created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'TICKET_RATE: too many messages, try again later';
  end if;
  return new;
end $$;


--
-- Name: request_analytics_refresh(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.request_analytics_refresh(p_workspace uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  m bigint := floor(extract(epoch from now()) / 60);
  n integer := 0;
begin
  if p_workspace is null or not is_workspace_member(p_workspace) then
    raise exception 'not_a_member';
  end if;

  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'followers_only', true, 'on_demand', true),
         now(),
         'snapshot:followers:od:' || cc.id::text || ':' || (m / 15)::text
  from connected_channels cc
  where cc.workspace_id = p_workspace
    and cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;

  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'snapshot_analytics',
         jsonb_build_object('channel_id', cc.id, 'on_demand', true),
         now(),
         'snapshot:full:' || cc.id::text || ':' || (m / analytics_interval_minutes(cc.provider::text, true))::text
  from connected_channels cc
  where cc.workspace_id = p_workspace
    and cc.status = 'connected'
    and (cc.api_backoff_until is null or cc.api_backoff_until < now())
  on conflict (idempotency_key) do nothing;

  return n;
end $$;


--
-- Name: rollup_post_status(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.rollup_post_status(p_post_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  cur text;
  total int;
  active int;
  sent int;
  failed int;
begin
  select status into cur from posts where id = p_post_id;
  if cur is null or cur not in ('queued', 'publishing', 'sent', 'partial', 'failed') then
    return;
  end if;
  select count(*),
         count(*) filter (where status in ('queued', 'publishing', 'pending', 'needs_approval')),
         count(*) filter (where status = 'sent'),
         count(*) filter (where status = 'failed')
    into total, active, sent, failed
    from post_targets where post_id = p_post_id;
  -- Nothing to judge, or still working, leave the post alone.
  if total = 0 or active > 0 then
    return;
  end if;
  if failed = 0 then
    update posts set status = 'sent', sent_at = coalesce(sent_at, now()), updated_at = now()
      where id = p_post_id;
  elsif sent = 0 then
    update posts set status = 'failed', updated_at = now() where id = p_post_id;
  else
    update posts set status = 'partial', updated_at = now() where id = p_post_id;
  end if;
end $$;


--
-- Name: set_member_billing(uuid, boolean); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.set_member_billing(p_member_id uuid, p_allowed boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
  v_role team_role;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.';
  end if;
  select workspace_id, role into v_ws, v_role
    from workspace_members
   where id = p_member_id and status <> 'removed';
  if not found then
    raise exception 'Teammate not found.';
  end if;
  if not (
    exists (select 1 from workspaces w where w.id = v_ws and w.owner_id = auth.uid())
    or workspace_role(v_ws) = 'owner'
  ) then
    raise exception 'Only the workspace owner can choose who manages billing.';
  end if;
  if v_role <> 'admin' then
    raise exception 'Only admins can be allowed to manage billing.';
  end if;
  update workspace_members set can_manage_billing = coalesce(p_allowed, false) where id = p_member_id;
end $$;


--
-- Name: set_member_grants(uuid, public.provider_key[], boolean); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.set_member_grants(p_member_id uuid, p_providers public.provider_key[] DEFAULT '{}'::public.provider_key[], p_all_channels boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from workspace_members where id = p_member_id;
  if v_ws is null then
    raise exception 'Member not found.';
  end if;
  if not (
    workspace_role(v_ws) in ('owner', 'admin')
    or v_ws in (select id from workspaces where owner_id = auth.uid())
  ) then
    raise exception 'Only owners and admins can change grants.';
  end if;
  update workspace_members set all_channels = p_all_channels where id = p_member_id;
  delete from member_channel_grants where member_id = p_member_id;
  if not p_all_channels and p_providers is not null and cardinality(p_providers) > 0 then
    insert into member_channel_grants (member_id, provider)
    select p_member_id, unnest(p_providers)
    on conflict do nothing;
  end if;
end $$;


--
-- Name: set_member_role(uuid, public.team_role); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.set_member_role(p_member_id uuid, p_role public.team_role) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_ws uuid;
  v_target team_role;
  v_caller team_role;
begin
  if p_role = 'owner' then
    raise exception 'Ownership cannot be granted this way.';
  end if;
  select workspace_id, role into v_ws, v_target
    from workspace_members where id = p_member_id and status <> 'removed';
  if not found then
    raise exception 'Teammate not found.';
  end if;
  if v_target = 'owner' then
    raise exception 'The workspace owner keeps their role.';
  end if;
  v_caller := workspace_role(v_ws);
  -- The workspace creator always counts as owner.
  if v_ws in (select id from workspaces where owner_id = auth.uid()) then
    v_caller := 'owner';
  end if;
  if v_caller = 'admin' and v_target <> 'member' then
    raise exception 'Admins can only change members.';
  end if;
  if v_caller not in ('owner', 'admin') then
    raise exception 'Only owners and admins can change roles.';
  end if;
  update workspace_members set role = p_role where id = p_member_id;
end $$;


--
-- Name: set_my_country(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.set_my_country(p_country text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  c text := upper(btrim(coalesce(p_country, '')));
begin
  -- XX = unknown, T1 = Tor (Cloudflare's codes); neither is a country.
  if auth.uid() is null or c !~ '^[A-Z]{2}$' or c in ('XX', 'T1') then
    return;
  end if;
  update public.profiles
     set signup_country = c, signup_country_at = now()
   where id = auth.uid() and signup_country is null;
  update public.profiles
     set country = c, country_at = now()
   where id = auth.uid()
     and (country is distinct from c or country_at is null or country_at < now() - interval '1 day');
end;
$_$;


--
-- Name: set_signup_country_from_meta(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.set_signup_country_from_meta() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  c text := upper(btrim(coalesce(new.raw_user_meta_data ->> 'signup_country', '')));
begin
  if c ~ '^[A-Z]{2}$' and c not in ('XX', 'T1') then
    update public.profiles
       set signup_country = c, signup_country_at = now()
     where id = new.id and signup_country is null;
  end if;
  return new;
end;
$_$;


--
-- Name: signup_gmail_key(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.signup_gmail_key(e text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when split_part(lower(e), '@', 2) in ('gmail.com', 'googlemail.com')
      then replace(split_part(split_part(lower(e), '@', 1), '+', 1), '.', '') || '@gmail.com'
    else null
  end;
$$;


--
-- Name: signup_is_big_provider(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.signup_is_big_provider(d text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  select d in (
    'gmail.com','googlemail.com','outlook.com','hotmail.com','live.com','msn.com','yahoo.com',
    'ymail.com','icloud.com','me.com','mac.com','proton.me','protonmail.com','pm.me','aol.com',
    'gmx.com','gmx.de','gmx.net','web.de','mail.com','yandex.com','yandex.ru','zoho.com',
    'qq.com','163.com','126.com','naver.com','hanmail.net','mail.ru','fastmail.com','tutanota.com',
    'yahoo.co.uk','yahoo.co.jp','yahoo.com.my','hotmail.co.uk','outlook.my','live.com.my'
  ) or d like '%.edu' or d like '%.edu.%' or d like '%.gov' or d like '%.gov.%';
$$;


--
-- Name: snapshot_post_media_on_delete(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.snapshot_post_media_on_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
begin
  create temp table if not exists _post_media_snapshot (
    post_id uuid not null,
    media_id uuid not null
  ) on commit drop;
  insert into _post_media_snapshot (post_id, media_id)
  select post_id, media_id from public.post_media where post_id = old.id;
  return old;
end;
$$;


--
-- Name: storage_workspace_id(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.storage_workspace_id(obj_name text) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  return split_part(obj_name, '/', 1)::uuid;
exception when others then
  return null;
end $$;


--
-- Name: sweep_publish_state(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.sweep_publish_state() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  n integer := 0;
  pid uuid;
begin
  -- 1) Present, past-date posts that can never publish (zero targets).
  update posts
  set status = 'failed', updated_at = now()
  where status in ('queued', 'publishing')
    and scheduled_at is not null
    and scheduled_at <= now() - interval '1 minute'
    and not exists (select 1 from post_targets pt where pt.post_id = posts.id);
  get diagnostics n = row_count;

  -- 2) Targets the worker claimed but never settled (crashed after the lock,
  --    before mark_target_*): no live job and stale. Sent if a remote id
  --    landed, else failed so the user sees it and can retry.
  update post_targets pt
  set status = case when coalesce(pt.remote_id, '') <> '' then 'sent' else 'failed' end,
      sent_at = case when coalesce(pt.remote_id, '') <> '' then coalesce(pt.sent_at, now()) else pt.sent_at end,
      last_error = case when coalesce(pt.remote_id, '') = ''
                        then coalesce(pt.last_error, 'publish stalled, no worker settled it')
                        else null end,
      updated_at = now()
  where pt.status = 'publishing'
    and pt.updated_at < now() - interval '10 minutes'
    and not exists (
      select 1 from job_queue j
      where j.idempotency_key = 'publish_target:' || pt.id::text
        and j.status in ('queued', 'running')
    );

  -- 3) Roll the target outcome up to any post still mid-flight.
  for pid in select id from posts where status in ('queued', 'publishing') loop
    perform rollup_post_status(pid);
  end loop;

  return n;
end $$;


--
-- Name: sync_ai_reply_draft_status(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.sync_ai_reply_draft_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_draft uuid;
begin
  v_draft := nullif(new.payload->>'ai_draft_id', '')::uuid;
  if v_draft is null then
    return new;
  end if;

  if new.status = 'done' then
    update public.ai_reply_drafts
       set status = 'sent', sent_at = coalesce(sent_at, now()), reason = null
     where id = v_draft and status = 'sending';
  elsif new.status in ('failed', 'dead') then
    update public.ai_reply_drafts
       set status = 'failed', reason = coalesce(new.last_error, reason, 'send failed')
     where id = v_draft and status = 'sending';
  end if;
  return new;
exception when others then
  -- Ledger bookkeeping must never break job completion.
  return new;
end;
$$;


--
-- Name: sync_auto_reply_event_status(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.sync_auto_reply_event_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_event uuid;
begin
  v_event := nullif(new.payload->>'auto_event_id', '')::uuid;
  if v_event is null then
    return new;
  end if;

  if new.status = 'done' then
    update public.auto_reply_events
       set status = 'sent', sent_at = coalesce(sent_at, now()), reason = null
     where id = v_event and status = 'queued';
  elsif new.status in ('failed', 'dead') then
    update public.auto_reply_events
       set status = 'failed', reason = coalesce(new.last_error, reason, 'send failed')
     where id = v_event and status = 'queued';
  end if;
  return new;
end;
$$;


--
-- Name: sync_interval_minutes(text, text, boolean); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
  select case
    when p_provider in ('facebook', 'instagram') then case when coalesce(p_webhook, false) then 60 else 5 end
    when p_provider = 'x' then 15
    when p_provider in ('threads', 'youtube') then 30
    else 5
  end
$$;


--
-- Name: sync_publish_job(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.sync_publish_job() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_key text;
  v_post_status text;
  v_post_at timestamptz;
  v_at timestamptz;
begin
  if tg_op = 'DELETE' then
    delete from job_queue
    where idempotency_key = 'publish_target:' || old.id::text
      and status = 'queued';
    return old;
  end if;

  v_key := 'publish_target:' || new.id::text;

  -- Only a queued target belongs in the publish queue. Draft, approval and
  -- finished targets drop their pending job so a cancelled post never fires.
  if new.status <> 'queued' then
    delete from job_queue where idempotency_key = v_key and status = 'queued';
    return new;
  end if;

  select status, scheduled_at into v_post_status, v_post_at
  from posts where id = new.post_id;

  if v_post_status is null
     or v_post_status not in ('queued', 'publishing', 'partial', 'sent') then
    delete from job_queue where idempotency_key = v_key and status = 'queued';
    return new;
  end if;

  -- Target time wins, the post carries the earliest slot of the group.
  v_at := coalesce(new.scheduled_at, v_post_at, now());

  insert into job_queue (kind, payload, run_at, idempotency_key)
  values ('publish_target', jsonb_build_object('post_target_id', new.id), v_at, v_key)
  on conflict (idempotency_key) do update
    set run_at = excluded.run_at,
        -- A queued job only moves; a finished/failed one is a deliberate
        -- re-queue (retry button, publish now) and starts clean.
        status = case
          when job_queue.status in ('done', 'failed', 'dead') then 'queued'
          else job_queue.status
        end,
        attempts = case
          when job_queue.status in ('done', 'failed', 'dead') then 0
          else job_queue.attempts
        end,
        requeue_count = case
          when job_queue.status in ('done', 'failed', 'dead')
            then job_queue.requeue_count + 1
          else job_queue.requeue_count
        end,
        locked_at = case
          when job_queue.status in ('done', 'failed', 'dead') then null
          else job_queue.locked_at
        end,
        locked_by = case
          when job_queue.status in ('done', 'failed', 'dead') then null
          else job_queue.locked_by
        end,
        last_error = case
          when job_queue.status in ('done', 'failed', 'dead') then null
          else job_queue.last_error
        end,
        updated_at = now()
    where job_queue.status in ('queued', 'done', 'failed', 'dead');

  return new;
end $$;


--
-- Name: touch_updated_at(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.touch_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  new.updated_at = now();
  return new;
end $$;


--
-- Name: track_channel_dead_since(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.track_channel_dead_since() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if new.status = 'connected' then
    new.dead_since := null;
  elsif new.dead_since is null then
    new.dead_since := now();
  end if;
  return new;
end $$;


--
-- Name: vault_create_secret(text, text, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.vault_create_secret(secret text, secret_name text, secret_description text DEFAULT ''::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'vault'
    AS $$
declare
  sid uuid;
begin
  select vault.create_secret(secret, secret_name, secret_description) into sid;
  return sid;
end $$;


--
-- Name: vault_delete_secret(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.vault_delete_secret(secret_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  delete from vault.secrets where id = secret_id;
end $$;


--
-- Name: vault_delete_secret_by_name(text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.vault_delete_secret_by_name(secret_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  delete from vault.secrets where name = secret_name;
end $$;


--
-- Name: vault_read_secret(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.vault_read_secret(secret_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'vault'
    AS $$
declare
  plain text;
begin
  select decrypted_secret into plain
    from vault.decrypted_secrets
   where id = secret_id;
  return plain;
end $$;


--
-- Name: vault_update_secret(uuid, text); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.vault_update_secret(secret_id uuid, secret text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'vault'
    AS $$
begin
  perform vault.update_secret(secret_id, secret);
end $$;


--
-- Name: workspace_ai_providers_drop_secret(); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_ai_providers_drop_secret() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'vault'
    AS $$
begin
  if old.key_secret_id is not null then
    perform vault.delete_secret(old.key_secret_id);
  end if;
  return old;
exception when others then
  -- A missing secret must never block the delete.
  return old;
end $$;


--
-- Name: workspace_entitlement(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_entitlement(p_workspace_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
  v_plan text;
  v jsonb;
begin
  if not (public.is_workspace_member(p_workspace_id) or public.is_app_admin()) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;

  v_plan := public.workspace_plan(p_workspace_id);

  -- Falls back to the Free row if a plan is somehow absent from plan_limits.
  select jsonb_build_object(
    'plan', v_plan,
    'limits', jsonb_build_object(
      'channels', pl.channels,
      'scheduledPostsPerChannel', pl.scheduled_posts_per_channel,
      'aiCredits', case when public.is_self_hosted() then null else pl.ai_credits end,
      'users', pl.users,
      'workspaces', pl.workspaces,
      'storageBytes', pl.storage_bytes,
      'watermarkRequired', pl.watermark_required
    )
  ) into v
  from public.plan_limits pl
  where pl.plan in (v_plan, 'free')
  order by (pl.plan = v_plan) desc
  limit 1;

  return v;
end $$;


--
-- Name: workspace_plan(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_plan(p_workspace_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select public.owner_plan((select owner_id from public.workspaces where id = p_workspace_id));
$$;


--
-- Name: workspace_role(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_role(w_id uuid) RETURNS public.team_role
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select role from workspace_members
  where workspace_id = w_id and user_id = auth.uid() and status = 'active'
  limit 1;
$$;


--
-- Name: workspace_storage_limit(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_storage_limit(p_workspace_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select storage_bytes
    from public.plan_limits
   where plan = public.workspace_plan(p_workspace_id);
$$;


--
-- Name: workspace_storage_used(uuid); Type: FUNCTION; Schema: public
--

CREATE FUNCTION public.workspace_storage_used(p_workspace_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(sum(byte_size), 0)::bigint
    from public.media_assets
   where workspace_id = p_workspace_id
     and status = 'ready';
$$;


--
-- Name: reports; Type: TABLE; Schema: public
--

CREATE TABLE public.reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid,
    user_id uuid NOT NULL,
    email text DEFAULT ''::text NOT NULL,
    kind text DEFAULT 'bug'::text NOT NULL,
    subject text DEFAULT ''::text NOT NULL,
    body text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    admin_note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    notified_at timestamp with time zone,
    CONSTRAINT reports_kind_check CHECK ((kind = ANY (ARRAY['bug'::text, 'idea'::text, 'billing'::text, 'other'::text, 'safety'::text]))),
    CONSTRAINT reports_status_check CHECK ((status = ANY (ARRAY['open'::text, 'triaged'::text, 'resolved'::text, 'closed'::text])))
);


--
-- Name: profiles; Type: TABLE; Schema: public
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text NOT NULL,
    full_name text,
    avatar_url text,
    notif_posts boolean DEFAULT true NOT NULL,
    notif_comments boolean DEFAULT true NOT NULL,
    notif_weekly boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    notif_marketing boolean DEFAULT false NOT NULL,
    locale text DEFAULT 'en'::text NOT NULL,
    active_workspace_id uuid,
    country text,
    country_at timestamp with time zone,
    signup_country text,
    signup_country_at timestamp with time zone,
    notif_onboarding boolean DEFAULT true NOT NULL,
    CONSTRAINT profiles_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
    CONSTRAINT profiles_locale_check CHECK ((locale = ANY (ARRAY['en'::text, 'es'::text, 'fr'::text, 'de'::text, 'ja'::text, 'ko'::text, 'zh'::text]))),
    CONSTRAINT profiles_signup_country_check CHECK (((signup_country IS NULL) OR (signup_country ~ '^[A-Z]{2}$'::text)))
);


--
-- Name: COLUMN profiles.active_workspace_id; Type: COMMENT; Schema: public
--

COMMENT ON COLUMN public.profiles.active_workspace_id IS 'Last team the user actively switched to. Read by web (getWorkspaceContext) and mobile (myWorkspace) so both clients agree; the per-device pin is only the offline fallback.';


--
-- Name: subscriptions; Type: TABLE; Schema: public
--

CREATE TABLE public.subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    plan text DEFAULT 'free'::text NOT NULL,
    billing_interval text,
    status text DEFAULT 'free'::text NOT NULL,
    stripe_customer_id text,
    stripe_subscription_id text,
    stripe_price_id text,
    current_period_start timestamp with time zone,
    current_period_end timestamp with time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    billing_provider text DEFAULT 'stripe'::text NOT NULL,
    play_purchase_token text,
    play_product_id text,
    play_order_id text,
    trial_started_at timestamp with time zone,
    CONSTRAINT subscriptions_billing_interval_check CHECK ((billing_interval = ANY (ARRAY['monthly'::text, 'annual'::text]))),
    CONSTRAINT subscriptions_billing_provider_check CHECK ((billing_provider = ANY (ARRAY['stripe'::text, 'google_play'::text]))),
    CONSTRAINT subscriptions_plan_check CHECK ((plan = ANY (ARRAY['free'::text, 'solo'::text, 'team'::text, 'business'::text, 'ultimate'::text]))),
    CONSTRAINT subscriptions_status_check CHECK ((status = ANY (ARRAY['free'::text, 'trialing'::text, 'active'::text, 'past_due'::text, 'canceled'::text, 'unpaid'::text, 'incomplete'::text, 'incomplete_expired'::text, 'lifetime'::text])))
);


--
-- Name: COLUMN subscriptions.trial_started_at; Type: COMMENT; Schema: public
--

COMMENT ON COLUMN public.subscriptions.trial_started_at IS 'When this owner first started a paid-plan trial (Stripe or Google Play). Kept after the trial ends to block repeat trials.';


--
-- Name: workspaces; Type: TABLE; Schema: public
--

CREATE TABLE public.workspaces (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text DEFAULT 'My team'::text NOT NULL,
    owner_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    show_watermark boolean DEFAULT true NOT NULL,
    avatar_url text
);


--
-- Name: report_messages; Type: TABLE; Schema: public
--

CREATE TABLE public.report_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    report_id uuid NOT NULL,
    author text NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    notified_at timestamp with time zone,
    CONSTRAINT report_messages_author_check CHECK ((author = ANY (ARRAY['user'::text, 'support'::text]))),
    CONSTRAINT report_messages_body_check CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 4000)))
);


--
-- Name: integration_keys; Type: TABLE; Schema: private
--

CREATE TABLE private.integration_keys (
    name text NOT NULL,
    value text NOT NULL
);


--
-- Name: ai_reply_drafts; Type: TABLE; Schema: public
--

CREATE TABLE public.ai_reply_drafts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    target_kind text NOT NULL,
    target_id uuid NOT NULL,
    conversation_id uuid,
    platform text NOT NULL,
    author_name text,
    author_key text,
    target_preview text,
    draft_text text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'generating'::text NOT NULL,
    reason text,
    auto boolean DEFAULT false NOT NULL,
    model text,
    job_id bigint,
    decided_by uuid,
    decided_at timestamp with time zone,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_reply_drafts_status_check CHECK ((status = ANY (ARRAY['generating'::text, 'pending'::text, 'needs_human'::text, 'sending'::text, 'sent'::text, 'failed'::text, 'dismissed'::text]))),
    CONSTRAINT ai_reply_drafts_target_kind_check CHECK ((target_kind = ANY (ARRAY['comment'::text, 'message'::text])))
);


--
-- Name: ai_reply_settings; Type: TABLE; Schema: public
--

CREATE TABLE public.ai_reply_settings (
    workspace_id uuid NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    comments boolean DEFAULT true NOT NULL,
    messages boolean DEFAULT true NOT NULL,
    mode text DEFAULT 'draft'::text NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    daily_cap integer DEFAULT 50 NOT NULL,
    updated_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_reply_settings_daily_cap_check CHECK (((daily_cap >= 1) AND (daily_cap <= 1000))),
    CONSTRAINT ai_reply_settings_instructions_check CHECK ((char_length(instructions) <= 1500)),
    CONSTRAINT ai_reply_settings_mode_check CHECK ((mode = ANY (ARRAY['draft'::text, 'auto'::text])))
);


--
-- Name: ai_usage_events; Type: TABLE; Schema: public
--

CREATE TABLE public.ai_usage_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid,
    action text NOT NULL,
    credits integer NOT NULL,
    model text,
    request_id text NOT NULL,
    status text DEFAULT 'ok'::text NOT NULL,
    month text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_usage_events_status_check CHECK ((status = ANY (ARRAY['ok'::text, 'rejected'::text, 'refunded'::text])))
);


--
-- Name: announcement_reads; Type: TABLE; Schema: public
--

CREATE TABLE public.announcement_reads (
    announcement_id uuid NOT NULL,
    user_id uuid NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL,
    dismissed_at timestamp with time zone
);


--
-- Name: announcements; Type: TABLE; Schema: public
--

CREATE TABLE public.announcements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text DEFAULT 'announcement'::text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    href text,
    platforms text[] DEFAULT ARRAY['web'::text, 'ios'::text, 'android'::text] NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT announcements_kind_check CHECK ((kind = ANY (ARRAY['update'::text, 'policy'::text, 'bug'::text, 'announcement'::text]))),
    CONSTRAINT announcements_platforms_check CHECK (((platforms <@ ARRAY['web'::text, 'ios'::text, 'android'::text]) AND (COALESCE(array_length(platforms, 1), 0) >= 1)))
);


--
-- Name: app_admins; Type: TABLE; Schema: public
--

CREATE TABLE public.app_admins (
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: approvals; Type: TABLE; Schema: public
--

CREATE TABLE public.approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    post_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    requested_by uuid,
    decided_by uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    comment text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    decided_at timestamp with time zone,
    CONSTRAINT approvals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'changes_requested'::text])))
);


--
-- Name: auto_reply_events; Type: TABLE; Schema: public
--

CREATE TABLE public.auto_reply_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    rule_id uuid,
    channel_id uuid NOT NULL,
    target_kind text NOT NULL,
    target_id uuid NOT NULL,
    conversation_id uuid,
    external_post_id text,
    external_id text,
    author_key text,
    target_preview text,
    status text DEFAULT 'queued'::text NOT NULL,
    reason text,
    reply_text text,
    job_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT auto_reply_events_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'sent'::text, 'skipped'::text, 'failed'::text, 'canceled'::text]))),
    CONSTRAINT auto_reply_events_target_kind_check CHECK ((target_kind = ANY (ARRAY['comment'::text, 'message'::text])))
);


--
-- Name: auto_reply_rules; Type: TABLE; Schema: public
--

CREATE TABLE public.auto_reply_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    dry_run boolean DEFAULT false NOT NULL,
    scope text NOT NULL,
    channel_id uuid,
    match_mode text DEFAULT 'word'::text NOT NULL,
    keywords text[] DEFAULT '{}'::text[] NOT NULL,
    keyword_mode text DEFAULT 'any'::text NOT NULL,
    reply_text text NOT NULL,
    delay_seconds integer DEFAULT 60 NOT NULL,
    max_age_minutes integer DEFAULT 60 NOT NULL,
    daily_cap integer DEFAULT 50 NOT NULL,
    per_post_cap integer DEFAULT 20 NOT NULL,
    cooldown_minutes integer DEFAULT 1440 NOT NULL,
    first_reply_only boolean DEFAULT false NOT NULL,
    escalate_keywords text[] DEFAULT '{}'::text[] NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT auto_reply_rules_cooldown_minutes_check CHECK (((cooldown_minutes >= 0) AND (cooldown_minutes <= 43200))),
    CONSTRAINT auto_reply_rules_daily_cap_check CHECK (((daily_cap >= 1) AND (daily_cap <= 1000))),
    CONSTRAINT auto_reply_rules_delay_seconds_check CHECK (((delay_seconds >= 0) AND (delay_seconds <= 3600))),
    CONSTRAINT auto_reply_rules_keyword_mode_check CHECK ((keyword_mode = ANY (ARRAY['any'::text, 'all'::text]))),
    CONSTRAINT auto_reply_rules_match_mode_check CHECK ((match_mode = ANY (ARRAY['word'::text, 'contains'::text, 'exact'::text]))),
    CONSTRAINT auto_reply_rules_max_age_minutes_check CHECK (((max_age_minutes >= 1) AND (max_age_minutes <= 10080))),
    CONSTRAINT auto_reply_rules_per_post_cap_check CHECK (((per_post_cap >= 1) AND (per_post_cap <= 500))),
    CONSTRAINT auto_reply_rules_scope_check CHECK ((scope = ANY (ARRAY['comments'::text, 'messages'::text, 'both'::text])))
);


--
-- Name: auto_reply_settings; Type: TABLE; Schema: public
--

CREATE TABLE public.auto_reply_settings (
    workspace_id uuid NOT NULL,
    paused boolean DEFAULT false NOT NULL,
    dry_run boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: billing_events; Type: TABLE; Schema: public
--

CREATE TABLE public.billing_events (
    event_id text NOT NULL,
    type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: channel_alerts_sent; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_alerts_sent (
    channel_id uuid NOT NULL,
    kind text NOT NULL,
    ref_at timestamp with time zone NOT NULL,
    sent_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT channel_alerts_sent_kind_check CHECK ((kind = ANY (ARRAY['expiring_7d'::text, 'expiring_1d'::text, 'dead_email'::text])))
);


--
-- Name: channel_identities; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_identities (
    channel_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    provider text NOT NULL,
    username text NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT channel_identities_username_check CHECK ((username ~ '^[a-z0-9._-]{1,100}$'::text))
);


--
-- Name: channel_messages; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    author_name text,
    author_handle text,
    body text DEFAULT ''::text NOT NULL,
    has_media boolean DEFAULT false NOT NULL,
    external_created_at timestamp with time zone,
    reply_to_external_id text,
    raw jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: channel_posts; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    post_target_id uuid,
    url text,
    body text,
    thumbnail text,
    media_kind text,
    posted_at timestamp with time zone,
    likes integer DEFAULT 0 NOT NULL,
    comments integer DEFAULT 0 NOT NULL,
    shares integer DEFAULT 0 NOT NULL,
    saves integer DEFAULT 0 NOT NULL,
    clicks integer DEFAULT 0 NOT NULL,
    views bigint,
    note text,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: channel_stats; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_stats (
    channel_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    provider text NOT NULL,
    followers bigint,
    note text,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: channel_stats_history; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_stats_history (
    channel_id uuid NOT NULL,
    captured_on date NOT NULL,
    workspace_id uuid NOT NULL,
    provider text NOT NULL,
    followers bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: channel_tokens; Type: TABLE; Schema: public
--

CREATE TABLE public.channel_tokens (
    channel_id uuid NOT NULL,
    access_token_secret_id uuid,
    refresh_token_secret_id uuid,
    token_type text,
    expires_at timestamp with time zone,
    refresh_expires_at timestamp with time zone,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    rotation_counter integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    refresh_fingerprint text,
    refresh_lock_until timestamp with time zone
);


--
-- Name: comment_posts; Type: TABLE; Schema: public
--

CREATE TABLE public.comment_posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    platform text NOT NULL,
    external_id text NOT NULL,
    url text,
    body text,
    thumbnail text,
    media_kind text,
    posted_at timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    comment_count integer,
    comments_synced_at timestamp with time zone
);


--
-- Name: comments; Type: TABLE; Schema: public
--

CREATE TABLE public.comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    platform text NOT NULL,
    external_post_id text,
    external_id text NOT NULL,
    parent_external_id text,
    author_name text,
    author_avatar text,
    body text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    status text DEFAULT 'new'::text NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    is_own boolean DEFAULT false NOT NULL,
    CONSTRAINT comments_status_check CHECK ((status = ANY (ARRAY['new'::text, 'replied'::text, 'resolved'::text, 'ignored'::text, 'hidden'::text, 'deleted'::text])))
);

ALTER TABLE ONLY public.comments REPLICA IDENTITY FULL;


--
-- Name: community_reads; Type: TABLE; Schema: public
--

CREATE TABLE public.community_reads (
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    comments_seen_at timestamp with time zone,
    messages_seen_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: connected_channels; Type: TABLE; Schema: public
--

CREATE TABLE public.connected_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    connected_by uuid,
    provider public.provider_key NOT NULL,
    external_id text NOT NULL,
    display_name text,
    handle text,
    instance_url text,
    parent_id uuid,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    status text DEFAULT 'connected'::text NOT NULL,
    last_error text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    connected_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    api_backoff_until timestamp with time zone,
    comments_cursor text,
    dead_since timestamp with time zone,
    CONSTRAINT connected_channels_status_check CHECK ((status = ANY (ARRAY['connected'::text, 'expired'::text, 'revoked'::text, 'error'::text])))
);


--
-- Name: content_bank_folders; Type: TABLE; Schema: public
--

CREATE TABLE public.content_bank_folders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    bank_id uuid NOT NULL,
    parent_id uuid,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_bank_folders_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 80)))
);


--
-- Name: content_bank_items; Type: TABLE; Schema: public
--

CREATE TABLE public.content_bank_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    bank_id uuid NOT NULL,
    folder_id uuid,
    created_by uuid DEFAULT auth.uid(),
    kind text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    use_for text DEFAULT 'facts'::text NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    source_url text,
    source_post_target_id uuid,
    template_ref text,
    media_id uuid,
    search tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('simple'::regconfig, COALESCE(title, ''::text)), 'A'::"char") || setweight(to_tsvector('simple'::regconfig, COALESCE(body, ''::text)), 'B'::"char"))) STORED,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_bank_items_body_check CHECK ((char_length(body) <= 20000)),
    CONSTRAINT content_bank_items_kind_check CHECK ((kind = ANY (ARRAY['note'::text, 'link'::text, 'post'::text, 'template'::text, 'media'::text, 'brand'::text]))),
    CONSTRAINT content_bank_items_source_url_check CHECK (((source_url IS NULL) OR (char_length(source_url) <= 2000))),
    CONSTRAINT content_bank_items_template_ref_check CHECK (((template_ref IS NULL) OR (char_length(template_ref) <= 120))),
    CONSTRAINT content_bank_items_title_check CHECK ((char_length(title) <= 200)),
    CONSTRAINT content_bank_items_use_for_check CHECK ((use_for = ANY (ARRAY['facts'::text, 'style'::text, 'both'::text])))
);


--
-- Name: content_banks; Type: TABLE; Schema: public
--

CREATE TABLE public.content_banks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    created_by uuid DEFAULT auth.uid(),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT content_banks_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 80)))
);


--
-- Name: conversations; Type: TABLE; Schema: public
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    platform text NOT NULL,
    external_id text NOT NULL,
    participant_name text,
    participant_avatar text,
    last_message_at timestamp with time zone,
    unread_count integer DEFAULT 0 NOT NULL,
    cursor text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    participant_external_id text
);

ALTER TABLE ONLY public.conversations REPLICA IDENTITY FULL;


--
-- Name: design_renders; Type: TABLE; Schema: public
--

CREATE TABLE public.design_renders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    project jsonb NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    image_urls text[] DEFAULT '{}'::text[] NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT design_renders_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'rendering'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: draft_media; Type: TABLE; Schema: public
--

CREATE TABLE public.draft_media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    family text NOT NULL,
    draft_id uuid NOT NULL,
    kind text NOT NULL,
    ref text NOT NULL,
    caption text,
    state text DEFAULT 'pending'::text NOT NULL,
    url text,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT draft_media_family_check CHECK ((family = ANY (ARRAY['blog'::text, 'library'::text, 'seo'::text, 'content'::text]))),
    CONSTRAINT draft_media_kind_check CHECK ((kind = ANY (ARRAY['photo'::text, 'video'::text, 'link'::text]))),
    CONSTRAINT draft_media_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: job_queue_id_seq; Type: SEQUENCE; Schema: public
--

CREATE SEQUENCE public.job_queue_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: job_queue_id_seq; Type: SEQUENCE OWNED BY; Schema: public
--

ALTER SEQUENCE public.job_queue_id_seq OWNED BY public.job_queue.id;


--
-- Name: library_items; Type: TABLE; Schema: public
--

CREATE TABLE public.library_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    client_id text NOT NULL,
    kind text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT library_items_kind_check CHECK ((kind = ANY (ARRAY['idea'::text, 'template'::text, 'project'::text, 'voice'::text])))
);


--
-- Name: link_blocks; Type: TABLE; Schema: public
--

CREATE TABLE public.link_blocks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    kind text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    subtitle text DEFAULT ''::text NOT NULL,
    url text,
    price text DEFAULT ''::text NOT NULL,
    media_id uuid,
    visible boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    media2_id uuid,
    deleted_at timestamp with time zone,
    layout jsonb DEFAULT '{}'::jsonb NOT NULL,
    style jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT link_blocks_data_check CHECK ((pg_column_size(data) <= 32768)),
    CONSTRAINT link_blocks_kind_check CHECK ((kind = ANY (ARRAY['link'::text, 'product'::text, 'embed'::text, 'header'::text, 'social'::text, 'faq'::text, 'dropdown'::text, 'flip'::text, 'banner'::text, 'video'::text, 'collection'::text, 'image'::text]))),
    CONSTRAINT link_blocks_layout_check CHECK (((jsonb_typeof(layout) = 'object'::text) AND (pg_column_size(layout) <= 512))),
    CONSTRAINT link_blocks_price_check CHECK ((char_length(price) <= 40)),
    CONSTRAINT link_blocks_style_check CHECK (((jsonb_typeof(style) = 'object'::text) AND (pg_column_size(style) <= 1024))),
    CONSTRAINT link_blocks_subtitle_check CHECK ((char_length(subtitle) <= 300)),
    CONSTRAINT link_blocks_title_check CHECK ((char_length(title) <= 120)),
    CONSTRAINT link_blocks_url_check CHECK (((url IS NULL) OR ((char_length(url) <= 2000) AND (url ~* '^https?://'::text))))
);


--
-- Name: link_events; Type: TABLE; Schema: public
--

CREATE TABLE public.link_events (
    id bigint NOT NULL,
    page_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    block_id uuid,
    kind text NOT NULL,
    referrer text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    visitor text,
    device text,
    country text,
    item smallint,
    CONSTRAINT link_events_country_check CHECK (((country IS NULL) OR (country ~ '^[A-Z]{2}$'::text))),
    CONSTRAINT link_events_device_check CHECK (((device IS NULL) OR (device = ANY (ARRAY['mobile'::text, 'tablet'::text, 'desktop'::text])))),
    CONSTRAINT link_events_item_check CHECK (((item IS NULL) OR ((item >= 0) AND (item <= 99)))),
    CONSTRAINT link_events_kind_check CHECK ((kind = ANY (ARRAY['view'::text, 'click'::text]))),
    CONSTRAINT link_events_referrer_check CHECK (((referrer IS NULL) OR (char_length(referrer) <= 120))),
    CONSTRAINT link_events_visitor_check CHECK (((visitor IS NULL) OR (visitor ~ '^[0-9a-f]{16}$'::text)))
);


--
-- Name: link_events_id_seq; Type: SEQUENCE; Schema: public
--

CREATE SEQUENCE public.link_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: link_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public
--

ALTER SEQUENCE public.link_events_id_seq OWNED BY public.link_events.id;


--
-- Name: link_files; Type: TABLE; Schema: public
--

CREATE TABLE public.link_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    uploaded_by uuid,
    object_key text NOT NULL,
    name text NOT NULL,
    byte_size bigint NOT NULL,
    mime_type text,
    upload_id text,
    status text DEFAULT 'uploading'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT link_files_byte_size_check CHECK ((byte_size > 0)),
    CONSTRAINT link_files_mime_type_check CHECK (((mime_type IS NULL) OR (char_length(mime_type) <= 200))),
    CONSTRAINT link_files_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 200))),
    CONSTRAINT link_files_object_key_check CHECK ((char_length(object_key) <= 512)),
    CONSTRAINT link_files_status_check CHECK ((status = ANY (ARRAY['uploading'::text, 'ready'::text])))
);


--
-- Name: link_orders; Type: TABLE; Schema: public
--

CREATE TABLE public.link_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    page_id uuid,
    block_id uuid,
    stripe_account_id text NOT NULL,
    checkout_session_id text NOT NULL,
    payment_intent_id text,
    title text DEFAULT ''::text NOT NULL,
    amount_total integer NOT NULL,
    currency text NOT NULL,
    fee_amount integer DEFAULT 0 NOT NULL,
    buyer_email text,
    buyer_name text,
    shipping jsonb,
    status text DEFAULT 'paid'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT link_orders_amount_total_check CHECK ((amount_total >= 0)),
    CONSTRAINT link_orders_buyer_email_check CHECK (((buyer_email IS NULL) OR (char_length(buyer_email) <= 320))),
    CONSTRAINT link_orders_buyer_name_check CHECK (((buyer_name IS NULL) OR (char_length(buyer_name) <= 200))),
    CONSTRAINT link_orders_currency_check CHECK ((currency ~ '^[a-z]{3}$'::text)),
    CONSTRAINT link_orders_fee_amount_check CHECK ((fee_amount >= 0)),
    CONSTRAINT link_orders_shipping_check CHECK (((shipping IS NULL) OR (pg_column_size(shipping) <= 4096))),
    CONSTRAINT link_orders_status_check CHECK ((status = ANY (ARRAY['paid'::text, 'refunded'::text, 'partially_refunded'::text]))),
    CONSTRAINT link_orders_title_check CHECK ((char_length(title) <= 120))
);


--
-- Name: link_page_releases; Type: TABLE; Schema: public
--

CREATE TABLE public.link_page_releases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    version integer NOT NULL,
    doc jsonb NOT NULL,
    published_by uuid DEFAULT auth.uid(),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT link_page_releases_doc_check CHECK (((jsonb_typeof(doc) = 'object'::text) AND (pg_column_size(doc) <= 524288))),
    CONSTRAINT link_page_releases_version_check CHECK ((version > 0))
);


--
-- Name: link_pages; Type: TABLE; Schema: public
--

CREATE TABLE public.link_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid DEFAULT auth.uid(),
    handle text NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    avatar_media_id uuid,
    theme text DEFAULT 'light'::text NOT NULL,
    appearance jsonb DEFAULT '{}'::jsonb NOT NULL,
    published boolean DEFAULT true NOT NULL,
    show_branding boolean DEFAULT true NOT NULL,
    show_latest_posts boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    layout jsonb DEFAULT '{}'::jsonb NOT NULL,
    profile jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT link_pages_appearance_check CHECK ((pg_column_size(appearance) <= 4096)),
    CONSTRAINT link_pages_bio_check CHECK ((char_length(bio) <= 300)),
    CONSTRAINT link_pages_handle_check CHECK ((handle ~ '^[a-z0-9][a-z0-9_.]{1,28}[a-z0-9_]$'::text)),
    CONSTRAINT link_pages_layout_check CHECK (((jsonb_typeof(layout) = 'object'::text) AND (pg_column_size(layout) <= 1024))),
    CONSTRAINT link_pages_profile_check CHECK (((jsonb_typeof(profile) = 'object'::text) AND (pg_column_size(profile) <= 1024))),
    CONSTRAINT link_pages_theme_check CHECK (((char_length(theme) >= 1) AND (char_length(theme) <= 30))),
    CONSTRAINT link_pages_title_check CHECK ((char_length(title) <= 80))
);


--
-- Name: link_stats_daily; Type: TABLE; Schema: public
--

CREATE TABLE public.link_stats_daily (
    page_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    views integer DEFAULT 0 NOT NULL,
    visitors integer DEFAULT 0 NOT NULL,
    clicks integer DEFAULT 0 NOT NULL
);


--
-- Name: link_stats_dims; Type: TABLE; Schema: public
--

CREATE TABLE public.link_stats_dims (
    page_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    day date NOT NULL,
    dim text NOT NULL,
    key text NOT NULL,
    views integer DEFAULT 0 NOT NULL,
    clicks integer DEFAULT 0 NOT NULL,
    CONSTRAINT link_stats_dims_dim_check CHECK ((dim = ANY (ARRAY['referrer'::text, 'country'::text, 'device'::text, 'block'::text, 'item'::text]))),
    CONSTRAINT link_stats_dims_key_check CHECK ((char_length(key) <= 160))
);


--
-- Name: mcp_confirmations; Type: TABLE; Schema: public
--

CREATE TABLE public.mcp_confirmations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    key_id uuid NOT NULL,
    tool text NOT NULL,
    args_hash text NOT NULL,
    token_hash text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_logs; Type: TABLE; Schema: public
--

CREATE TABLE public.mcp_logs (
    id bigint NOT NULL,
    workspace_id uuid NOT NULL,
    key_id uuid,
    user_id uuid,
    tool text NOT NULL,
    outcome text NOT NULL,
    latency_ms integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_logs_id_seq; Type: SEQUENCE; Schema: public
--

ALTER TABLE public.mcp_logs ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.mcp_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: media_assets; Type: TABLE; Schema: public
--

CREATE TABLE public.media_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    uploaded_by uuid,
    storage_path text NOT NULL,
    kind text NOT NULL,
    mime_type text,
    byte_size bigint,
    width integer,
    height integer,
    duration_ms integer,
    checksum text,
    status text DEFAULT 'uploading'::text NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    storage_backend text DEFAULT 'supabase'::text NOT NULL,
    original_filename text,
    thumb_path text,
    upload_id text,
    CONSTRAINT media_assets_kind_check CHECK ((kind = ANY (ARRAY['image'::text, 'video'::text]))),
    CONSTRAINT media_assets_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'uploading'::text, 'ready'::text, 'failed'::text, 'deleted'::text]))),
    CONSTRAINT media_assets_storage_backend_check CHECK ((storage_backend = ANY (ARRAY['supabase'::text, 'r2'::text, 'both'::text])))
);


--
-- Name: media_integrations; Type: TABLE; Schema: public
--

CREATE TABLE public.media_integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    provider text NOT NULL,
    access_secret_id uuid NOT NULL,
    refresh_secret_id uuid NOT NULL,
    expires_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT media_integrations_provider_check CHECK ((provider = ANY (ARRAY['google'::text, 'dropbox'::text, 'canva'::text, 'onedrive'::text])))
);


--
-- Name: media_uploads; Type: TABLE; Schema: public
--

CREATE TABLE public.media_uploads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    media_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    upload_id text NOT NULL,
    part_size bigint NOT NULL,
    total_parts integer NOT NULL,
    parts jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: member_account_grants; Type: TABLE; Schema: public
--

CREATE TABLE public.member_account_grants (
    member_id uuid NOT NULL,
    channel_id uuid NOT NULL
);


--
-- Name: member_channel_grants; Type: TABLE; Schema: public
--

CREATE TABLE public.member_channel_grants (
    member_id uuid NOT NULL,
    provider public.provider_key NOT NULL
);


--
-- Name: messages; Type: TABLE; Schema: public
--

CREATE TABLE public.messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    external_id text,
    direction text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    sent_at timestamp with time zone NOT NULL,
    status text DEFAULT 'sent'::text NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT messages_direction_check CHECK ((direction = ANY (ARRAY['in'::text, 'out'::text]))),
    CONSTRAINT messages_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text])))
);

ALTER TABLE ONLY public.messages REPLICA IDENTITY FULL;


--
-- Name: notifications; Type: TABLE; Schema: public
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    href text,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    post_id uuid
);

ALTER TABLE ONLY public.notifications REPLICA IDENTITY FULL;


--
-- Name: notion_connections; Type: TABLE; Schema: public
--

CREATE TABLE public.notion_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid NOT NULL,
    notion_workspace_id text NOT NULL,
    notion_workspace_name text DEFAULT ''::text NOT NULL,
    bot_id text,
    access_secret_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: notion_imports; Type: TABLE; Schema: public
--

CREATE TABLE public.notion_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid NOT NULL,
    database_id text NOT NULL,
    database_title text DEFAULT ''::text NOT NULL,
    mapping jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    progress_done integer DEFAULT 0 NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    cursor text,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notion_imports_status_check CHECK ((status = ANY (ARRAY['running'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: oauth_clients; Type: TABLE; Schema: public
--

CREATE TABLE public.oauth_clients (
    client_id text NOT NULL,
    client_name text NOT NULL,
    redirect_uris text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: oauth_codes; Type: TABLE; Schema: public
--

CREATE TABLE public.oauth_codes (
    code_hash text NOT NULL,
    client_id text NOT NULL,
    user_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    scopes text[] NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    team_access text DEFAULT 'own'::text NOT NULL,
    team_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);


--
-- Name: oauth_grants; Type: TABLE; Schema: public
--

CREATE TABLE public.oauth_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    client_id text NOT NULL,
    user_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    key_id uuid NOT NULL,
    scopes text[] NOT NULL,
    refresh_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    team_access text DEFAULT 'own'::text NOT NULL,
    team_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL
);


--
-- Name: oauth_states; Type: TABLE; Schema: public
--

CREATE TABLE public.oauth_states (
    state text NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid,
    provider public.provider_key NOT NULL,
    code_verifier_secret_id uuid,
    redirect_target text,
    pending jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '00:15:00'::interval) NOT NULL,
    consumed_at timestamp with time zone
);


--
-- Name: plan_limits; Type: TABLE; Schema: public
--

CREATE TABLE public.plan_limits (
    plan text NOT NULL,
    channels integer,
    scheduled_posts_per_channel integer,
    ai_credits integer,
    users integer,
    workspaces integer,
    watermark_required boolean DEFAULT false NOT NULL,
    storage_bytes bigint,
    banks integer,
    bank_items integer,
    link_pages integer
);


--
-- Name: platform_comments; Type: TABLE; Schema: public
--

CREATE TABLE public.platform_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    channel_id uuid,
    provider text NOT NULL,
    post_target_id uuid,
    comment_id text NOT NULL,
    parent_id text,
    author text,
    author_avatar text,
    message text NOT NULL,
    like_count integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    replied_at timestamp with time zone,
    reply_text text
);


--
-- Name: post_media; Type: TABLE; Schema: public
--

CREATE TABLE public.post_media (
    post_id uuid NOT NULL,
    media_id uuid NOT NULL,
    "position" integer DEFAULT 0 NOT NULL
);


--
-- Name: post_sources; Type: TABLE; Schema: public
--

CREATE TABLE public.post_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    post_id uuid NOT NULL,
    source_type text NOT NULL,
    source_id text NOT NULL,
    external_row_id text NOT NULL,
    content_hash text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT post_sources_source_type_check CHECK ((source_type = ANY (ARRAY['notion'::text, 'sheets'::text])))
);


--
-- Name: post_stats; Type: TABLE; Schema: public
--

CREATE TABLE public.post_stats (
    post_target_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    post_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    provider text NOT NULL,
    likes integer DEFAULT 0 NOT NULL,
    comments integer DEFAULT 0 NOT NULL,
    shares integer DEFAULT 0 NOT NULL,
    views bigint,
    note text,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    saves integer DEFAULT 0 NOT NULL,
    clicks integer DEFAULT 0 NOT NULL
);


--
-- Name: post_targets; Type: TABLE; Schema: public
--

CREATE TABLE public.post_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    post_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    provider public.provider_key NOT NULL,
    format text,
    caption text,
    options jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    scheduled_at timestamp with time zone,
    remote_id text,
    remote_url text,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    sent_at timestamp with time zone,
    idempotency_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT post_targets_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'needs_approval'::text, 'queued'::text, 'publishing'::text, 'sent'::text, 'failed'::text, 'skipped'::text])))
);

ALTER TABLE ONLY public.post_targets REPLICA IDENTITY FULL;


--
-- Name: posts; Type: TABLE; Schema: public
--

CREATE TABLE public.posts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid,
    client_id text,
    title text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    scheduled_at timestamp with time zone,
    timezone text,
    source_design_project_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    chain_id uuid,
    chain_position integer DEFAULT 0 NOT NULL,
    CONSTRAINT posts_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'approval'::text, 'queued'::text, 'publishing'::text, 'sent'::text, 'partial'::text, 'failed'::text])))
);

ALTER TABLE ONLY public.posts REPLICA IDENTITY FULL;


--
-- Name: provider_daily_limits; Type: TABLE; Schema: public
--

CREATE TABLE public.provider_daily_limits (
    provider public.provider_key NOT NULL,
    max_per_24h integer NOT NULL,
    CONSTRAINT provider_daily_limits_max_per_24h_check CHECK ((max_per_24h > 0))
);


--
-- Name: push_tokens; Type: TABLE; Schema: public
--

CREATE TABLE public.push_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    workspace_id uuid,
    expo_token text NOT NULL,
    platform text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT push_tokens_platform_check CHECK ((platform = ANY (ARRAY[''::text, 'ios'::text, 'android'::text])))
);


--
-- Name: seller_accounts; Type: TABLE; Schema: public
--

CREATE TABLE public.seller_accounts (
    workspace_id uuid NOT NULL,
    stripe_account_id text NOT NULL,
    country text NOT NULL,
    charges_enabled boolean DEFAULT false NOT NULL,
    payouts_enabled boolean DEFAULT false NOT NULL,
    details_submitted boolean DEFAULT false NOT NULL,
    default_currency text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT seller_accounts_country_check CHECK ((country ~ '^[A-Z]{2}$'::text)),
    CONSTRAINT seller_accounts_default_currency_check CHECK (((default_currency IS NULL) OR (default_currency ~ '^[a-z]{3}$'::text))),
    CONSTRAINT seller_accounts_stripe_account_id_check CHECK ((stripe_account_id ~ '^acct_[A-Za-z0-9]+$'::text))
);


--
-- Name: sheets_connections; Type: TABLE; Schema: public
--

CREATE TABLE public.sheets_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid NOT NULL,
    access_secret_id uuid NOT NULL,
    refresh_secret_id uuid NOT NULL,
    expires_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sheets_imports; Type: TABLE; Schema: public
--

CREATE TABLE public.sheets_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    created_by uuid NOT NULL,
    spreadsheet_id text NOT NULL,
    spreadsheet_title text DEFAULT ''::text NOT NULL,
    sheet_title text DEFAULT ''::text NOT NULL,
    mapping jsonb DEFAULT '{}'::jsonb NOT NULL,
    options jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    progress_total integer DEFAULT 0 NOT NULL,
    progress_done integer DEFAULT 0 NOT NULL,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    cursor integer,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT sheets_imports_status_check CHECK ((status = ANY (ARRAY['running'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: signup_blocked_domains; Type: TABLE; Schema: public
--

CREATE TABLE public.signup_blocked_domains (
    domain text NOT NULL,
    CONSTRAINT signup_blocked_domains_domain_check CHECK ((domain = lower(domain)))
);


--
-- Name: signup_rejections; Type: TABLE; Schema: public
--

CREATE TABLE public.signup_rejections (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    email text,
    reason text NOT NULL
);


--
-- Name: signup_rejections_id_seq; Type: SEQUENCE; Schema: public
--

ALTER TABLE public.signup_rejections ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.signup_rejections_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: usage_counters; Type: TABLE; Schema: public
--

CREATE TABLE public.usage_counters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    month text NOT NULL,
    ai_generations integer DEFAULT 0 NOT NULL,
    posts integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_credits integer DEFAULT 0 NOT NULL
);


--
-- Name: web_popup_seen; Type: TABLE; Schema: public
--

CREATE TABLE public.web_popup_seen (
    popup_id uuid NOT NULL,
    user_id uuid NOT NULL,
    seen_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: web_popups; Type: TABLE; Schema: public
--

CREATE TABLE public.web_popups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    media_url text,
    media_kind text,
    cta_label text,
    cta_url text,
    starts_at timestamp with time zone DEFAULT now() NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT web_popups_body_check CHECK ((char_length(body) <= 1000)),
    CONSTRAINT web_popups_check CHECK ((ends_at > starts_at)),
    CONSTRAINT web_popups_check1 CHECK (((media_url IS NULL) = (media_kind IS NULL))),
    CONSTRAINT web_popups_cta_label_check CHECK (((cta_label IS NULL) OR (char_length(cta_label) <= 40))),
    CONSTRAINT web_popups_cta_url_check CHECK (((cta_url IS NULL) OR (cta_url ~ '^(https://|/)'::text))),
    CONSTRAINT web_popups_media_kind_check CHECK (((media_kind IS NULL) OR (media_kind = ANY (ARRAY['image'::text, 'video'::text])))),
    CONSTRAINT web_popups_media_url_check CHECK (((media_url IS NULL) OR (media_url ~ '^https://'::text))),
    CONSTRAINT web_popups_title_check CHECK (((char_length(btrim(title)) >= 1) AND (char_length(btrim(title)) <= 120)))
);


--
-- Name: workspace_ai_providers; Type: TABLE; Schema: public
--

CREATE TABLE public.workspace_ai_providers (
    workspace_id uuid NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    base_url text,
    key_secret_id uuid,
    key_hint text,
    enabled boolean DEFAULT true NOT NULL,
    last_checked_at timestamp with time zone,
    last_error text,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_ai_providers_base_url_check CHECK (((base_url IS NULL) OR (char_length(base_url) <= 300))),
    CONSTRAINT workspace_ai_providers_key_hint_check CHECK (((key_hint IS NULL) OR (char_length(key_hint) <= 12))),
    CONSTRAINT workspace_ai_providers_model_check CHECK (((char_length(model) >= 1) AND (char_length(model) <= 120))),
    CONSTRAINT workspace_ai_providers_provider_check CHECK ((provider = ANY (ARRAY['openai'::text, 'anthropic'::text, 'gemini'::text, 'openrouter'::text, 'compatible'::text])))
);


--
-- Name: workspace_api_keys; Type: TABLE; Schema: public
--

CREATE TABLE public.workspace_api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    key_hash text NOT NULL,
    key_prefix text NOT NULL,
    created_by uuid,
    scopes text[] DEFAULT '{posts:write}'::text[] NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    team_access text DEFAULT 'own'::text NOT NULL,
    team_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    CONSTRAINT workspace_api_keys_team_access_check CHECK ((team_access = ANY (ARRAY['own'::text, 'all'::text, 'selected'::text])))
);


--
-- Name: workspace_members; Type: TABLE; Schema: public
--

CREATE TABLE public.workspace_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    user_id uuid,
    email text NOT NULL,
    role public.team_role DEFAULT 'member'::public.team_role NOT NULL,
    status public.member_status DEFAULT 'invited'::public.member_status NOT NULL,
    all_channels boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    can_manage_billing boolean DEFAULT false NOT NULL
);


--
-- Name: job_queue id; Type: DEFAULT; Schema: public
--

ALTER TABLE ONLY public.job_queue ALTER COLUMN id SET DEFAULT nextval('public.job_queue_id_seq'::regclass);


--
-- Name: link_events id; Type: DEFAULT; Schema: public
--

ALTER TABLE ONLY public.link_events ALTER COLUMN id SET DEFAULT nextval('public.link_events_id_seq'::regclass);


--
-- Name: integration_keys integration_keys_pkey; Type: CONSTRAINT; Schema: private
--

ALTER TABLE ONLY private.integration_keys
    ADD CONSTRAINT integration_keys_pkey PRIMARY KEY (name);


--
-- Name: ai_reply_drafts ai_reply_drafts_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_drafts
    ADD CONSTRAINT ai_reply_drafts_pkey PRIMARY KEY (id);


--
-- Name: ai_reply_drafts ai_reply_drafts_target_kind_target_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_drafts
    ADD CONSTRAINT ai_reply_drafts_target_kind_target_id_key UNIQUE (target_kind, target_id);


--
-- Name: ai_reply_settings ai_reply_settings_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_settings
    ADD CONSTRAINT ai_reply_settings_pkey PRIMARY KEY (workspace_id);


--
-- Name: ai_usage_events ai_usage_events_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_pkey PRIMARY KEY (id);


--
-- Name: ai_usage_events ai_usage_events_request_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_request_id_key UNIQUE (request_id);


--
-- Name: announcement_reads announcement_reads_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_pkey PRIMARY KEY (announcement_id, user_id);


--
-- Name: announcements announcements_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_pkey PRIMARY KEY (id);


--
-- Name: app_admins app_admins_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.app_admins
    ADD CONSTRAINT app_admins_pkey PRIMARY KEY (user_id);


--
-- Name: approvals approvals_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.approvals
    ADD CONSTRAINT approvals_pkey PRIMARY KEY (id);


--
-- Name: auto_reply_events auto_reply_events_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_events
    ADD CONSTRAINT auto_reply_events_pkey PRIMARY KEY (id);


--
-- Name: auto_reply_events auto_reply_events_target_kind_target_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_events
    ADD CONSTRAINT auto_reply_events_target_kind_target_id_key UNIQUE (target_kind, target_id);


--
-- Name: auto_reply_rules auto_reply_rules_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_rules
    ADD CONSTRAINT auto_reply_rules_pkey PRIMARY KEY (id);


--
-- Name: auto_reply_settings auto_reply_settings_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_settings
    ADD CONSTRAINT auto_reply_settings_pkey PRIMARY KEY (workspace_id);


--
-- Name: billing_events billing_events_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.billing_events
    ADD CONSTRAINT billing_events_pkey PRIMARY KEY (event_id);


--
-- Name: channel_alerts_sent channel_alerts_sent_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_alerts_sent
    ADD CONSTRAINT channel_alerts_sent_pkey PRIMARY KEY (channel_id, kind, ref_at);


--
-- Name: channel_identities channel_identities_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_pkey PRIMARY KEY (channel_id);


--
-- Name: channel_messages channel_messages_channel_id_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_messages
    ADD CONSTRAINT channel_messages_channel_id_external_id_key UNIQUE (channel_id, external_id);


--
-- Name: channel_messages channel_messages_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_messages
    ADD CONSTRAINT channel_messages_pkey PRIMARY KEY (id);


--
-- Name: channel_posts channel_posts_channel_id_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_posts
    ADD CONSTRAINT channel_posts_channel_id_external_id_key UNIQUE (channel_id, external_id);


--
-- Name: channel_posts channel_posts_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_posts
    ADD CONSTRAINT channel_posts_pkey PRIMARY KEY (id);


--
-- Name: channel_stats_history channel_stats_history_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_stats_history
    ADD CONSTRAINT channel_stats_history_pkey PRIMARY KEY (channel_id, captured_on);


--
-- Name: channel_stats channel_stats_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_stats
    ADD CONSTRAINT channel_stats_pkey PRIMARY KEY (channel_id);


--
-- Name: channel_tokens channel_tokens_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_tokens
    ADD CONSTRAINT channel_tokens_pkey PRIMARY KEY (channel_id);


--
-- Name: comment_posts comment_posts_channel_id_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comment_posts
    ADD CONSTRAINT comment_posts_channel_id_external_id_key UNIQUE (channel_id, external_id);


--
-- Name: comment_posts comment_posts_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comment_posts
    ADD CONSTRAINT comment_posts_pkey PRIMARY KEY (id);


--
-- Name: comments comments_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);


--
-- Name: comments comments_platform_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_platform_external_id_key UNIQUE (platform, external_id);


--
-- Name: community_reads community_reads_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.community_reads
    ADD CONSTRAINT community_reads_pkey PRIMARY KEY (workspace_id, user_id);


--
-- Name: connected_channels connected_channels_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.connected_channels
    ADD CONSTRAINT connected_channels_pkey PRIMARY KEY (id);


--
-- Name: connected_channels connected_channels_workspace_id_provider_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.connected_channels
    ADD CONSTRAINT connected_channels_workspace_id_provider_external_id_key UNIQUE (workspace_id, provider, external_id);


--
-- Name: content_bank_folders content_bank_folders_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_folders
    ADD CONSTRAINT content_bank_folders_pkey PRIMARY KEY (id);


--
-- Name: content_bank_items content_bank_items_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_pkey PRIMARY KEY (id);


--
-- Name: content_banks content_banks_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_banks
    ADD CONSTRAINT content_banks_pkey PRIMARY KEY (id);


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);


--
-- Name: conversations conversations_platform_external_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_platform_external_id_key UNIQUE (platform, external_id);


--
-- Name: design_renders design_renders_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.design_renders
    ADD CONSTRAINT design_renders_pkey PRIMARY KEY (id);


--
-- Name: draft_media draft_media_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.draft_media
    ADD CONSTRAINT draft_media_pkey PRIMARY KEY (id);


--
-- Name: invites invites_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_pkey PRIMARY KEY (id);


--
-- Name: invites invites_token_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_token_key UNIQUE (token);


--
-- Name: job_queue job_queue_idempotency_key_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.job_queue
    ADD CONSTRAINT job_queue_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: job_queue job_queue_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.job_queue
    ADD CONSTRAINT job_queue_pkey PRIMARY KEY (id);


--
-- Name: library_items library_items_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.library_items
    ADD CONSTRAINT library_items_pkey PRIMARY KEY (id);


--
-- Name: library_items library_items_workspace_id_client_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.library_items
    ADD CONSTRAINT library_items_workspace_id_client_id_key UNIQUE (workspace_id, client_id);


--
-- Name: link_blocks link_blocks_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_blocks
    ADD CONSTRAINT link_blocks_pkey PRIMARY KEY (id);


--
-- Name: link_events link_events_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_events
    ADD CONSTRAINT link_events_pkey PRIMARY KEY (id);


--
-- Name: link_files link_files_object_key_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_files
    ADD CONSTRAINT link_files_object_key_key UNIQUE (object_key);


--
-- Name: link_files link_files_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_files
    ADD CONSTRAINT link_files_pkey PRIMARY KEY (id);


--
-- Name: link_orders link_orders_checkout_session_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_orders
    ADD CONSTRAINT link_orders_checkout_session_id_key UNIQUE (checkout_session_id);


--
-- Name: link_orders link_orders_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_orders
    ADD CONSTRAINT link_orders_pkey PRIMARY KEY (id);


--
-- Name: link_page_releases link_page_releases_page_id_version_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_page_releases
    ADD CONSTRAINT link_page_releases_page_id_version_key UNIQUE (page_id, version);


--
-- Name: link_page_releases link_page_releases_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_page_releases
    ADD CONSTRAINT link_page_releases_pkey PRIMARY KEY (id);


--
-- Name: link_pages link_pages_handle_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_pages
    ADD CONSTRAINT link_pages_handle_key UNIQUE (handle);


--
-- Name: link_pages link_pages_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_pages
    ADD CONSTRAINT link_pages_pkey PRIMARY KEY (id);


--
-- Name: link_stats_daily link_stats_daily_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_daily
    ADD CONSTRAINT link_stats_daily_pkey PRIMARY KEY (page_id, day);


--
-- Name: link_stats_dims link_stats_dims_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_dims
    ADD CONSTRAINT link_stats_dims_pkey PRIMARY KEY (page_id, day, dim, key);


--
-- Name: link_templates link_templates_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_templates
    ADD CONSTRAINT link_templates_pkey PRIMARY KEY (id);


--
-- Name: mcp_confirmations mcp_confirmations_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_confirmations
    ADD CONSTRAINT mcp_confirmations_pkey PRIMARY KEY (id);


--
-- Name: mcp_confirmations mcp_confirmations_token_hash_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_confirmations
    ADD CONSTRAINT mcp_confirmations_token_hash_key UNIQUE (token_hash);


--
-- Name: mcp_logs mcp_logs_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_logs
    ADD CONSTRAINT mcp_logs_pkey PRIMARY KEY (id);


--
-- Name: media_assets media_assets_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_assets
    ADD CONSTRAINT media_assets_pkey PRIMARY KEY (id);


--
-- Name: media_integrations media_integrations_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_integrations
    ADD CONSTRAINT media_integrations_pkey PRIMARY KEY (id);


--
-- Name: media_integrations media_integrations_user_id_provider_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_integrations
    ADD CONSTRAINT media_integrations_user_id_provider_key UNIQUE (user_id, provider);


--
-- Name: media_uploads media_uploads_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_uploads
    ADD CONSTRAINT media_uploads_pkey PRIMARY KEY (id);


--
-- Name: member_account_grants member_account_grants_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.member_account_grants
    ADD CONSTRAINT member_account_grants_pkey PRIMARY KEY (member_id, channel_id);


--
-- Name: member_channel_grants member_channel_grants_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.member_channel_grants
    ADD CONSTRAINT member_channel_grants_pkey PRIMARY KEY (member_id, provider);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: notion_connections notion_connections_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_pkey PRIMARY KEY (id);


--
-- Name: notion_connections notion_connections_workspace_id_notion_workspace_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_workspace_id_notion_workspace_id_key UNIQUE (workspace_id, notion_workspace_id);


--
-- Name: notion_imports notion_imports_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_imports
    ADD CONSTRAINT notion_imports_pkey PRIMARY KEY (id);


--
-- Name: oauth_clients oauth_clients_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_clients
    ADD CONSTRAINT oauth_clients_pkey PRIMARY KEY (client_id);


--
-- Name: oauth_codes oauth_codes_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_pkey PRIMARY KEY (code_hash);


--
-- Name: oauth_grants oauth_grants_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_pkey PRIMARY KEY (id);


--
-- Name: oauth_grants oauth_grants_refresh_hash_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_refresh_hash_key UNIQUE (refresh_hash);


--
-- Name: oauth_states oauth_states_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_states
    ADD CONSTRAINT oauth_states_pkey PRIMARY KEY (state);


--
-- Name: plan_limits plan_limits_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.plan_limits
    ADD CONSTRAINT plan_limits_pkey PRIMARY KEY (plan);


--
-- Name: platform_comments platform_comments_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.platform_comments
    ADD CONSTRAINT platform_comments_pkey PRIMARY KEY (id);


--
-- Name: platform_comments platform_comments_provider_comment_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.platform_comments
    ADD CONSTRAINT platform_comments_provider_comment_id_key UNIQUE (provider, comment_id);


--
-- Name: post_media post_media_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_media
    ADD CONSTRAINT post_media_pkey PRIMARY KEY (post_id, media_id);


--
-- Name: post_sources post_sources_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_sources
    ADD CONSTRAINT post_sources_pkey PRIMARY KEY (id);


--
-- Name: post_sources post_sources_workspace_id_source_type_source_id_external_ro_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_sources
    ADD CONSTRAINT post_sources_workspace_id_source_type_source_id_external_ro_key UNIQUE (workspace_id, source_type, source_id, external_row_id);


--
-- Name: post_stats post_stats_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_stats
    ADD CONSTRAINT post_stats_pkey PRIMARY KEY (post_target_id);


--
-- Name: post_targets post_targets_idempotency_key_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_targets
    ADD CONSTRAINT post_targets_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: post_targets post_targets_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_targets
    ADD CONSTRAINT post_targets_pkey PRIMARY KEY (id);


--
-- Name: post_targets post_targets_post_id_channel_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_targets
    ADD CONSTRAINT post_targets_post_id_channel_id_key UNIQUE (post_id, channel_id);


--
-- Name: posts posts_client_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_client_id_key UNIQUE (client_id);


--
-- Name: posts posts_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_pkey PRIMARY KEY (id);


--
-- Name: premium_handles premium_handles_checkout_session_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.premium_handles
    ADD CONSTRAINT premium_handles_checkout_session_id_key UNIQUE (checkout_session_id);


--
-- Name: premium_handles premium_handles_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.premium_handles
    ADD CONSTRAINT premium_handles_pkey PRIMARY KEY (handle);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: provider_daily_limits provider_daily_limits_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.provider_daily_limits
    ADD CONSTRAINT provider_daily_limits_pkey PRIMARY KEY (provider);


--
-- Name: push_tokens push_tokens_expo_token_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.push_tokens
    ADD CONSTRAINT push_tokens_expo_token_key UNIQUE (expo_token);


--
-- Name: push_tokens push_tokens_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.push_tokens
    ADD CONSTRAINT push_tokens_pkey PRIMARY KEY (id);


--
-- Name: report_messages report_messages_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.report_messages
    ADD CONSTRAINT report_messages_pkey PRIMARY KEY (id);


--
-- Name: reports reports_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id);


--
-- Name: seller_accounts seller_accounts_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.seller_accounts
    ADD CONSTRAINT seller_accounts_pkey PRIMARY KEY (workspace_id);


--
-- Name: seller_accounts seller_accounts_stripe_account_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.seller_accounts
    ADD CONSTRAINT seller_accounts_stripe_account_id_key UNIQUE (stripe_account_id);


--
-- Name: sheets_connections sheets_connections_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_connections
    ADD CONSTRAINT sheets_connections_pkey PRIMARY KEY (id);


--
-- Name: sheets_connections sheets_connections_workspace_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_connections
    ADD CONSTRAINT sheets_connections_workspace_id_key UNIQUE (workspace_id);


--
-- Name: sheets_imports sheets_imports_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_imports
    ADD CONSTRAINT sheets_imports_pkey PRIMARY KEY (id);


--
-- Name: signup_blocked_domains signup_blocked_domains_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.signup_blocked_domains
    ADD CONSTRAINT signup_blocked_domains_pkey PRIMARY KEY (domain);


--
-- Name: signup_rejections signup_rejections_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.signup_rejections
    ADD CONSTRAINT signup_rejections_pkey PRIMARY KEY (id);


--
-- Name: subscriptions subscriptions_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_pkey PRIMARY KEY (id);


--
-- Name: subscriptions subscriptions_workspace_id_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_workspace_id_key UNIQUE (workspace_id);


--
-- Name: usage_counters usage_counters_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.usage_counters
    ADD CONSTRAINT usage_counters_pkey PRIMARY KEY (id);


--
-- Name: usage_counters usage_counters_workspace_id_month_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.usage_counters
    ADD CONSTRAINT usage_counters_workspace_id_month_key UNIQUE (workspace_id, month);


--
-- Name: web_popup_seen web_popup_seen_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.web_popup_seen
    ADD CONSTRAINT web_popup_seen_pkey PRIMARY KEY (popup_id, user_id);


--
-- Name: web_popups web_popups_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.web_popups
    ADD CONSTRAINT web_popups_pkey PRIMARY KEY (id);


--
-- Name: workspace_ai_providers workspace_ai_providers_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_ai_providers
    ADD CONSTRAINT workspace_ai_providers_pkey PRIMARY KEY (workspace_id);


--
-- Name: workspace_api_keys workspace_api_keys_key_hash_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_api_keys
    ADD CONSTRAINT workspace_api_keys_key_hash_key UNIQUE (key_hash);


--
-- Name: workspace_api_keys workspace_api_keys_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_api_keys
    ADD CONSTRAINT workspace_api_keys_pkey PRIMARY KEY (id);


--
-- Name: workspace_members workspace_members_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_pkey PRIMARY KEY (id);


--
-- Name: workspace_members workspace_members_workspace_id_email_key; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_workspace_id_email_key UNIQUE (workspace_id, email);


--
-- Name: workspaces workspaces_pkey; Type: CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);


--
-- Name: ai_reply_drafts_author_idx; Type: INDEX; Schema: public
--

CREATE INDEX ai_reply_drafts_author_idx ON public.ai_reply_drafts USING btree (workspace_id, author_key, created_at DESC);


--
-- Name: ai_reply_drafts_ws_status_idx; Type: INDEX; Schema: public
--

CREATE INDEX ai_reply_drafts_ws_status_idx ON public.ai_reply_drafts USING btree (workspace_id, status, created_at DESC);


--
-- Name: ai_usage_events_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX ai_usage_events_ws_idx ON public.ai_usage_events USING btree (workspace_id, month, created_at DESC);


--
-- Name: announcements_recent_idx; Type: INDEX; Schema: public
--

CREATE INDEX announcements_recent_idx ON public.announcements USING btree (created_at DESC);


--
-- Name: approvals_post_idx; Type: INDEX; Schema: public
--

CREATE INDEX approvals_post_idx ON public.approvals USING btree (post_id);


--
-- Name: auto_reply_events_author_idx; Type: INDEX; Schema: public
--

CREATE INDEX auto_reply_events_author_idx ON public.auto_reply_events USING btree (workspace_id, author_key, created_at DESC);


--
-- Name: auto_reply_events_channel_idx; Type: INDEX; Schema: public
--

CREATE INDEX auto_reply_events_channel_idx ON public.auto_reply_events USING btree (channel_id, created_at DESC);


--
-- Name: auto_reply_events_rule_idx; Type: INDEX; Schema: public
--

CREATE INDEX auto_reply_events_rule_idx ON public.auto_reply_events USING btree (rule_id, created_at DESC);


--
-- Name: auto_reply_events_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX auto_reply_events_ws_idx ON public.auto_reply_events USING btree (workspace_id, created_at DESC);


--
-- Name: auto_reply_rules_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX auto_reply_rules_ws_idx ON public.auto_reply_rules USING btree (workspace_id, enabled, scope);


--
-- Name: channel_identities_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX channel_identities_workspace_idx ON public.channel_identities USING btree (workspace_id);


--
-- Name: channel_messages_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX channel_messages_workspace_idx ON public.channel_messages USING btree (workspace_id, created_at DESC);


--
-- Name: channel_posts_ws_posted_idx; Type: INDEX; Schema: public
--

CREATE INDEX channel_posts_ws_posted_idx ON public.channel_posts USING btree (workspace_id, posted_at DESC);


--
-- Name: channel_stats_history_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX channel_stats_history_workspace_idx ON public.channel_stats_history USING btree (workspace_id, captured_on);


--
-- Name: channel_stats_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX channel_stats_workspace_idx ON public.channel_stats USING btree (workspace_id);


--
-- Name: comment_posts_ws; Type: INDEX; Schema: public
--

CREATE INDEX comment_posts_ws ON public.comment_posts USING btree (workspace_id);


--
-- Name: comments_state_idx; Type: INDEX; Schema: public
--

CREATE INDEX comments_state_idx ON public.comments USING btree (workspace_id, status, created_at DESC) WHERE (status = ANY (ARRAY['resolved'::text, 'ignored'::text]));


--
-- Name: comments_unseen_idx; Type: INDEX; Schema: public
--

CREATE INDEX comments_unseen_idx ON public.comments USING btree (workspace_id, created_at DESC) WHERE ((status = 'new'::text) AND (is_own = false));


--
-- Name: comments_ws; Type: INDEX; Schema: public
--

CREATE INDEX comments_ws ON public.comments USING btree (workspace_id, created_at DESC);


--
-- Name: connected_channels_dead_since_idx; Type: INDEX; Schema: public
--

CREATE INDEX connected_channels_dead_since_idx ON public.connected_channels USING btree (dead_since) WHERE (dead_since IS NOT NULL);


--
-- Name: connected_channels_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX connected_channels_workspace_idx ON public.connected_channels USING btree (workspace_id);


--
-- Name: content_bank_folders_bank_idx; Type: INDEX; Schema: public
--

CREATE INDEX content_bank_folders_bank_idx ON public.content_bank_folders USING btree (bank_id, parent_id);


--
-- Name: content_bank_items_bank_idx; Type: INDEX; Schema: public
--

CREATE INDEX content_bank_items_bank_idx ON public.content_bank_items USING btree (bank_id, folder_id, updated_at DESC);


--
-- Name: content_bank_items_one_brand; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX content_bank_items_one_brand ON public.content_bank_items USING btree (bank_id) WHERE (kind = 'brand'::text);


--
-- Name: content_bank_items_one_import; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX content_bank_items_one_import ON public.content_bank_items USING btree (workspace_id, source_post_target_id) WHERE (source_post_target_id IS NOT NULL);


--
-- Name: content_bank_items_one_media; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX content_bank_items_one_media ON public.content_bank_items USING btree (bank_id, media_id) WHERE (media_id IS NOT NULL);


--
-- Name: content_bank_items_search_idx; Type: INDEX; Schema: public
--

CREATE INDEX content_bank_items_search_idx ON public.content_bank_items USING gin (search);


--
-- Name: content_bank_items_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX content_bank_items_ws_idx ON public.content_bank_items USING btree (workspace_id);


--
-- Name: content_banks_one_default; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX content_banks_one_default ON public.content_banks USING btree (workspace_id) WHERE is_default;


--
-- Name: content_banks_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX content_banks_ws_idx ON public.content_banks USING btree (workspace_id, created_at);


--
-- Name: conversations_ws; Type: INDEX; Schema: public
--

CREATE INDEX conversations_ws ON public.conversations USING btree (workspace_id, last_message_at DESC NULLS LAST);


--
-- Name: design_renders_created_idx; Type: INDEX; Schema: public
--

CREATE INDEX design_renders_created_idx ON public.design_renders USING btree (created_at);


--
-- Name: design_renders_queued_idx; Type: INDEX; Schema: public
--

CREATE INDEX design_renders_queued_idx ON public.design_renders USING btree (created_at) WHERE (status = 'queued'::text);


--
-- Name: draft_media_draft_idx; Type: INDEX; Schema: public
--

CREATE INDEX draft_media_draft_idx ON public.draft_media USING btree (family, draft_id);


--
-- Name: draft_media_pending_idx; Type: INDEX; Schema: public
--

CREATE INDEX draft_media_pending_idx ON public.draft_media USING btree (created_at) WHERE (state = 'pending'::text);


--
-- Name: idx_platform_comments_target; Type: INDEX; Schema: public
--

CREATE INDEX idx_platform_comments_target ON public.platform_comments USING btree (post_target_id);


--
-- Name: idx_platform_comments_ws; Type: INDEX; Schema: public
--

CREATE INDEX idx_platform_comments_ws ON public.platform_comments USING btree (workspace_id, created_at DESC);


--
-- Name: invites_token_idx; Type: INDEX; Schema: public
--

CREATE INDEX invites_token_idx ON public.invites USING btree (token);


--
-- Name: invites_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX invites_workspace_idx ON public.invites USING btree (workspace_id);


--
-- Name: job_queue_poll_idx; Type: INDEX; Schema: public
--

CREATE INDEX job_queue_poll_idx ON public.job_queue USING btree (status, run_at);


--
-- Name: library_items_workspace_kind_idx; Type: INDEX; Schema: public
--

CREATE INDEX library_items_workspace_kind_idx ON public.library_items USING btree (workspace_id, kind);


--
-- Name: link_blocks_page_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_blocks_page_idx ON public.link_blocks USING btree (page_id, "position");


--
-- Name: link_events_page_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_events_page_idx ON public.link_events USING btree (page_id, created_at DESC);


--
-- Name: link_events_time_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_events_time_idx ON public.link_events USING btree (created_at);


--
-- Name: link_files_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_files_ws_idx ON public.link_files USING btree (workspace_id, created_at DESC);


--
-- Name: link_orders_pi_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_orders_pi_idx ON public.link_orders USING btree (payment_intent_id);


--
-- Name: link_orders_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_orders_ws_idx ON public.link_orders USING btree (workspace_id, created_at DESC);


--
-- Name: link_page_releases_page_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_page_releases_page_idx ON public.link_page_releases USING btree (page_id, version DESC);


--
-- Name: link_pages_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_pages_ws_idx ON public.link_pages USING btree (workspace_id);


--
-- Name: link_templates_gallery_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_templates_gallery_idx ON public.link_templates USING btree (status, featured DESC, uses DESC);


--
-- Name: link_templates_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX link_templates_workspace_idx ON public.link_templates USING btree (workspace_id);


--
-- Name: mcp_confirmations_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX mcp_confirmations_ws_idx ON public.mcp_confirmations USING btree (workspace_id, key_id, created_at DESC);


--
-- Name: mcp_logs_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX mcp_logs_ws_idx ON public.mcp_logs USING btree (workspace_id, created_at DESC);


--
-- Name: media_assets_backend_idx; Type: INDEX; Schema: public
--

CREATE INDEX media_assets_backend_idx ON public.media_assets USING btree (storage_backend) WHERE (storage_backend <> 'r2'::text);


--
-- Name: media_assets_library_idx; Type: INDEX; Schema: public
--

CREATE INDEX media_assets_library_idx ON public.media_assets USING btree (workspace_id, created_at DESC) WHERE (status = 'ready'::text);


--
-- Name: media_assets_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX media_assets_workspace_idx ON public.media_assets USING btree (workspace_id);


--
-- Name: media_uploads_media_idx; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX media_uploads_media_idx ON public.media_uploads USING btree (media_id);


--
-- Name: media_uploads_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX media_uploads_workspace_idx ON public.media_uploads USING btree (workspace_id);


--
-- Name: messages_convo; Type: INDEX; Schema: public
--

CREATE INDEX messages_convo ON public.messages USING btree (conversation_id, sent_at);


--
-- Name: messages_external_key; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX messages_external_key ON public.messages USING btree (conversation_id, external_id);


--
-- Name: notifications_post_idx; Type: INDEX; Schema: public
--

CREATE INDEX notifications_post_idx ON public.notifications USING btree (post_id);


--
-- Name: notifications_user_idx; Type: INDEX; Schema: public
--

CREATE INDEX notifications_user_idx ON public.notifications USING btree (user_id, created_at DESC);


--
-- Name: notifications_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX notifications_ws_idx ON public.notifications USING btree (workspace_id, created_at DESC);


--
-- Name: notion_connections_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX notion_connections_ws_idx ON public.notion_connections USING btree (workspace_id);


--
-- Name: notion_imports_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX notion_imports_ws_idx ON public.notion_imports USING btree (workspace_id, created_at DESC);


--
-- Name: oauth_codes_expires_idx; Type: INDEX; Schema: public
--

CREATE INDEX oauth_codes_expires_idx ON public.oauth_codes USING btree (expires_at);


--
-- Name: oauth_states_expires_idx; Type: INDEX; Schema: public
--

CREATE INDEX oauth_states_expires_idx ON public.oauth_states USING btree (expires_at);


--
-- Name: post_sources_lookup_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_sources_lookup_idx ON public.post_sources USING btree (workspace_id, source_type, source_id);


--
-- Name: post_stats_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_stats_workspace_idx ON public.post_stats USING btree (workspace_id, post_id);


--
-- Name: post_targets_channel_scheduled_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_targets_channel_scheduled_idx ON public.post_targets USING btree (channel_id, scheduled_at);


--
-- Name: post_targets_channel_sent_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_targets_channel_sent_idx ON public.post_targets USING btree (channel_id, sent_at);


--
-- Name: post_targets_due_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_targets_due_idx ON public.post_targets USING btree (status, scheduled_at);


--
-- Name: post_targets_post_idx; Type: INDEX; Schema: public
--

CREATE INDEX post_targets_post_idx ON public.post_targets USING btree (post_id);


--
-- Name: posts_chain_idx; Type: INDEX; Schema: public
--

CREATE INDEX posts_chain_idx ON public.posts USING btree (chain_id, chain_position);


--
-- Name: posts_schedule_idx; Type: INDEX; Schema: public
--

CREATE INDEX posts_schedule_idx ON public.posts USING btree (status, scheduled_at);


--
-- Name: posts_sent_at_idx; Type: INDEX; Schema: public
--

CREATE INDEX posts_sent_at_idx ON public.posts USING btree (sent_at) WHERE ((status = ANY (ARRAY['sent'::text, 'partial'::text])) AND (sent_at IS NOT NULL));


--
-- Name: posts_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX posts_workspace_idx ON public.posts USING btree (workspace_id);


--
-- Name: push_tokens_user_idx; Type: INDEX; Schema: public
--

CREATE INDEX push_tokens_user_idx ON public.push_tokens USING btree (user_id);


--
-- Name: report_messages_report_idx; Type: INDEX; Schema: public
--

CREATE INDEX report_messages_report_idx ON public.report_messages USING btree (report_id, created_at);


--
-- Name: report_messages_unnotified_idx; Type: INDEX; Schema: public
--

CREATE INDEX report_messages_unnotified_idx ON public.report_messages USING btree (created_at) WHERE ((author = 'user'::text) AND (notified_at IS NULL));


--
-- Name: reports_status_created_idx; Type: INDEX; Schema: public
--

CREATE INDEX reports_status_created_idx ON public.reports USING btree (status, created_at DESC);


--
-- Name: sheets_imports_ws_idx; Type: INDEX; Schema: public
--

CREATE INDEX sheets_imports_ws_idx ON public.sheets_imports USING btree (workspace_id, created_at DESC);


--
-- Name: signup_rejections_at_idx; Type: INDEX; Schema: public
--

CREATE INDEX signup_rejections_at_idx ON public.signup_rejections USING btree (at DESC);


--
-- Name: subscriptions_play_purchase_token_key; Type: INDEX; Schema: public
--

CREATE UNIQUE INDEX subscriptions_play_purchase_token_key ON public.subscriptions USING btree (play_purchase_token) WHERE (play_purchase_token IS NOT NULL);


--
-- Name: web_popups_window_idx; Type: INDEX; Schema: public
--

CREATE INDEX web_popups_window_idx ON public.web_popups USING btree (ends_at DESC, starts_at);


--
-- Name: workspace_api_keys_workspace_idx; Type: INDEX; Schema: public
--

CREATE INDEX workspace_api_keys_workspace_idx ON public.workspace_api_keys USING btree (workspace_id);


--
-- Name: comments comments_auto_handle; Type: TRIGGER; Schema: public
--

CREATE TRIGGER comments_auto_handle BEFORE INSERT ON public.comments FOR EACH ROW EXECUTE FUNCTION public.comments_auto_handle();


--
-- Name: comments comments_enqueue_auto_reply; Type: TRIGGER; Schema: public
--

CREATE TRIGGER comments_enqueue_auto_reply AFTER INSERT ON public.comments FOR EACH ROW WHEN (((new.is_own = false) AND (new.status = 'new'::text) AND (new.created_at > (now() - '7 days'::interval)))) EXECUTE FUNCTION public.enqueue_auto_reply('comment');


--
-- Name: connected_channels connected_channels_dead_since; Type: TRIGGER; Schema: public
--

CREATE TRIGGER connected_channels_dead_since BEFORE INSERT OR UPDATE OF status ON public.connected_channels FOR EACH ROW EXECUTE FUNCTION public.track_channel_dead_since();


--
-- Name: connected_channels connected_channels_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER connected_channels_limit BEFORE INSERT ON public.connected_channels FOR EACH ROW EXECUTE FUNCTION public.enforce_channel_limit();


--
-- Name: content_banks content_bank_count_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_count_limit BEFORE INSERT ON public.content_banks FOR EACH ROW EXECUTE FUNCTION public.enforce_content_bank_count();


--
-- Name: content_bank_folders content_bank_folder_check; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_folder_check BEFORE INSERT OR UPDATE OF bank_id, parent_id, workspace_id ON public.content_bank_folders FOR EACH ROW EXECUTE FUNCTION public.content_bank_folder_check();


--
-- Name: content_bank_folders content_bank_folders_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_folders_bump_updated_at BEFORE UPDATE ON public.content_bank_folders FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: content_bank_items content_bank_item_check; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_item_check BEFORE INSERT OR UPDATE OF bank_id, folder_id, workspace_id, media_id, kind ON public.content_bank_items FOR EACH ROW EXECUTE FUNCTION public.content_bank_item_check();


--
-- Name: content_bank_items content_bank_items_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_items_bump_updated_at BEFORE UPDATE ON public.content_bank_items FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: content_bank_items content_bank_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_bank_limit BEFORE INSERT ON public.content_bank_items FOR EACH ROW EXECUTE FUNCTION public.enforce_content_bank_limit();


--
-- Name: content_banks content_banks_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER content_banks_bump_updated_at BEFORE UPDATE ON public.content_banks FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: job_queue job_queue_ai_reply_status; Type: TRIGGER; Schema: public
--

CREATE TRIGGER job_queue_ai_reply_status AFTER UPDATE OF status ON public.job_queue FOR EACH ROW WHEN ((new.payload ? 'ai_draft_id'::text)) EXECUTE FUNCTION public.sync_ai_reply_draft_status();


--
-- Name: job_queue job_queue_auto_reply_status; Type: TRIGGER; Schema: public
--

CREATE TRIGGER job_queue_auto_reply_status AFTER UPDATE OF status ON public.job_queue FOR EACH ROW WHEN ((new.payload ? 'auto_event_id'::text)) EXECUTE FUNCTION public.sync_auto_reply_event_status();


--
-- Name: library_items library_items_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER library_items_bump_updated_at BEFORE UPDATE ON public.library_items FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: link_blocks link_block_check; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_block_check BEFORE INSERT OR UPDATE OF page_id, workspace_id, media_id, media2_id, kind, data, style ON public.link_blocks FOR EACH ROW EXECUTE FUNCTION public.link_block_check();


--
-- Name: link_blocks link_block_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_block_limit BEFORE INSERT OR UPDATE OF deleted_at, page_id ON public.link_blocks FOR EACH ROW EXECUTE FUNCTION public.enforce_link_block_limit();


--
-- Name: link_blocks link_blocks_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_blocks_bump_updated_at BEFORE UPDATE ON public.link_blocks FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: link_files link_files_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_files_bump_updated_at BEFORE UPDATE ON public.link_files FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: link_orders link_orders_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_orders_bump_updated_at BEFORE UPDATE ON public.link_orders FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: link_pages link_page_check; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_page_check BEFORE INSERT OR UPDATE ON public.link_pages FOR EACH ROW EXECUTE FUNCTION public.link_page_check();


--
-- Name: link_pages link_page_first_release; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_page_first_release AFTER INSERT ON public.link_pages FOR EACH ROW EXECUTE FUNCTION public.link_page_first_release();


--
-- Name: link_pages link_page_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_page_limit BEFORE INSERT ON public.link_pages FOR EACH ROW EXECUTE FUNCTION public.enforce_link_page_limit();


--
-- Name: link_pages link_pages_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_pages_bump_updated_at BEFORE UPDATE ON public.link_pages FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: link_templates link_template_check; Type: TRIGGER; Schema: public
--

CREATE TRIGGER link_template_check BEFORE INSERT OR UPDATE ON public.link_templates FOR EACH ROW EXECUTE FUNCTION public.link_template_check();


--
-- Name: messages messages_enqueue_auto_reply; Type: TRIGGER; Schema: public
--

CREATE TRIGGER messages_enqueue_auto_reply AFTER INSERT ON public.messages FOR EACH ROW WHEN (((new.direction = 'in'::text) AND (new.sent_at > (now() - '7 days'::interval)))) EXECUTE FUNCTION public.enqueue_auto_reply('message');


--
-- Name: invites notif_accept_invite; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_accept_invite AFTER UPDATE OF accepted_at ON public.invites FOR EACH ROW WHEN (((new.accepted_at IS NOT NULL) AND (old.accepted_at IS NULL))) EXECUTE FUNCTION public.notif_on_accept_invite();


--
-- Name: approvals notif_approval_decided; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_approval_decided AFTER UPDATE OF status ON public.approvals FOR EACH ROW WHEN (((new.status <> old.status) AND (new.status = ANY (ARRAY['approved'::text, 'changes_requested'::text])))) EXECUTE FUNCTION public.notif_on_approval_decided();


--
-- Name: approvals notif_approval_open; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_approval_open AFTER INSERT ON public.approvals FOR EACH ROW WHEN ((new.status = 'pending'::text)) EXECUTE FUNCTION public.notif_on_approval_open();


--
-- Name: workspace_members notif_member_removed; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_member_removed AFTER UPDATE OF status ON public.workspace_members FOR EACH ROW WHEN (((new.status = 'removed'::public.member_status) AND (old.status <> 'removed'::public.member_status))) EXECUTE FUNCTION public.notif_on_member_removed();


--
-- Name: notifications notif_push; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_push AFTER INSERT ON public.notifications FOR EACH ROW WHEN ((new.kind = ANY (ARRAY['target_sent'::text, 'target_failed'::text, 'channel_expired'::text, 'channel_expiring'::text, 'ticket_reply'::text]))) EXECUTE FUNCTION public.notif_queue_push();


--
-- Name: workspace_members notif_role_change; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_role_change AFTER UPDATE OF role ON public.workspace_members FOR EACH ROW WHEN ((new.role IS DISTINCT FROM old.role)) EXECUTE FUNCTION public.notif_on_role_change();


--
-- Name: post_targets notif_target_status; Type: TRIGGER; Schema: public
--

CREATE TRIGGER notif_target_status AFTER UPDATE OF status ON public.post_targets FOR EACH ROW WHEN ((new.status = ANY (ARRAY['sent'::text, 'failed'::text]))) EXECUTE FUNCTION public.notif_on_target_status();


--
-- Name: post_targets post_targets_daily_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER post_targets_daily_limit BEFORE INSERT OR UPDATE ON public.post_targets FOR EACH ROW EXECUTE FUNCTION public.enforce_daily_post_limit();


--
-- Name: post_targets post_targets_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER post_targets_limit BEFORE INSERT ON public.post_targets FOR EACH ROW EXECUTE FUNCTION public.enforce_scheduled_post_limit();


--
-- Name: posts posts_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER posts_bump_updated_at BEFORE UPDATE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: report_messages report_message_after_insert; Type: TRIGGER; Schema: public
--

CREATE TRIGGER report_message_after_insert AFTER INSERT ON public.report_messages FOR EACH ROW EXECUTE FUNCTION public.report_message_after_insert();


--
-- Name: report_messages report_message_before_insert; Type: TRIGGER; Schema: public
--

CREATE TRIGGER report_message_before_insert BEFORE INSERT ON public.report_messages FOR EACH ROW EXECUTE FUNCTION public.report_message_before_insert();


--
-- Name: reports reports_single_open; Type: TRIGGER; Schema: public
--

CREATE TRIGGER reports_single_open BEFORE INSERT ON public.reports FOR EACH ROW EXECUTE FUNCTION public.enforce_single_open_report();


--
-- Name: seller_accounts seller_accounts_bump_updated_at; Type: TRIGGER; Schema: public
--

CREATE TRIGGER seller_accounts_bump_updated_at BEFORE UPDATE ON public.seller_accounts FOR EACH ROW EXECUTE FUNCTION public.bump_updated_at();


--
-- Name: ai_reply_drafts trg_ai_reply_drafts_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_ai_reply_drafts_touch BEFORE UPDATE ON public.ai_reply_drafts FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: ai_reply_settings trg_ai_reply_settings_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_ai_reply_settings_touch BEFORE UPDATE ON public.ai_reply_settings FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: auto_reply_rules trg_auto_reply_rules_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_auto_reply_rules_touch BEFORE UPDATE ON public.auto_reply_rules FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: auto_reply_settings trg_auto_reply_settings_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_auto_reply_settings_touch BEFORE UPDATE ON public.auto_reply_settings FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: channel_tokens trg_channel_tokens_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_channel_tokens_touch BEFORE UPDATE ON public.channel_tokens FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: connected_channels trg_connected_channels_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_connected_channels_touch BEFORE UPDATE ON public.connected_channels FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: job_queue trg_job_queue_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_job_queue_touch BEFORE UPDATE ON public.job_queue FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: platform_comments trg_platform_comment_notify; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_platform_comment_notify AFTER INSERT ON public.platform_comments FOR EACH ROW EXECUTE FUNCTION public.notify_on_platform_comment();


--
-- Name: post_targets trg_post_targets_enqueue; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_post_targets_enqueue AFTER INSERT OR UPDATE OF status, scheduled_at ON public.post_targets FOR EACH ROW EXECUTE FUNCTION public.enqueue_target_job();


--
-- Name: post_targets trg_post_targets_queue_job; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_post_targets_queue_job AFTER INSERT OR DELETE OR UPDATE ON public.post_targets FOR EACH ROW EXECUTE FUNCTION public.sync_publish_job();


--
-- Name: post_targets trg_post_targets_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_post_targets_touch BEFORE UPDATE ON public.post_targets FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: posts trg_posts_media_cleanup; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_posts_media_cleanup AFTER DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.enqueue_media_cleanup_on_post_delete();


--
-- Name: posts trg_posts_media_snapshot; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_posts_media_snapshot BEFORE DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.snapshot_post_media_on_delete();


--
-- Name: posts trg_posts_remote_del_enqueue; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_posts_remote_del_enqueue AFTER DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.enqueue_remote_deletes_after();


--
-- Name: posts trg_posts_remote_del_snapshot; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_posts_remote_del_snapshot BEFORE DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.enqueue_remote_deletes_on_post_delete();


--
-- Name: posts trg_posts_touch; Type: TRIGGER; Schema: public
--

CREATE TRIGGER trg_posts_touch BEFORE UPDATE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


--
-- Name: workspace_ai_providers workspace_ai_providers_drop_secret; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspace_ai_providers_drop_secret AFTER DELETE ON public.workspace_ai_providers FOR EACH ROW EXECUTE FUNCTION public.workspace_ai_providers_drop_secret();


--
-- Name: workspace_members workspace_members_billing_role; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspace_members_billing_role BEFORE INSERT OR UPDATE OF role ON public.workspace_members FOR EACH ROW EXECUTE FUNCTION public.clear_billing_on_demotion();


--
-- Name: workspace_members workspace_members_guard; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspace_members_guard BEFORE INSERT OR DELETE OR UPDATE ON public.workspace_members FOR EACH ROW EXECUTE FUNCTION public.guard_workspace_member_write();


--
-- Name: workspace_members workspace_members_seat_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspace_members_seat_limit BEFORE INSERT ON public.workspace_members FOR EACH ROW EXECUTE FUNCTION public.enforce_seat_limit();


--
-- Name: workspaces workspaces_limit; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspaces_limit BEFORE INSERT ON public.workspaces FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_limit();


--
-- Name: workspaces workspaces_watermark_required; Type: TRIGGER; Schema: public
--

CREATE TRIGGER workspaces_watermark_required BEFORE INSERT OR UPDATE ON public.workspaces FOR EACH ROW EXECUTE FUNCTION public.enforce_watermark_required();


--
-- Name: ai_reply_drafts ai_reply_drafts_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_drafts
    ADD CONSTRAINT ai_reply_drafts_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: ai_reply_drafts ai_reply_drafts_decided_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_drafts
    ADD CONSTRAINT ai_reply_drafts_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: ai_reply_drafts ai_reply_drafts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_drafts
    ADD CONSTRAINT ai_reply_drafts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: ai_reply_settings ai_reply_settings_updated_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_settings
    ADD CONSTRAINT ai_reply_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: ai_reply_settings ai_reply_settings_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_reply_settings
    ADD CONSTRAINT ai_reply_settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: ai_usage_events ai_usage_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: ai_usage_events ai_usage_events_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.ai_usage_events
    ADD CONSTRAINT ai_usage_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: announcement_reads announcement_reads_announcement_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_announcement_id_fkey FOREIGN KEY (announcement_id) REFERENCES public.announcements(id) ON DELETE CASCADE;


--
-- Name: announcement_reads announcement_reads_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.announcement_reads
    ADD CONSTRAINT announcement_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: announcements announcements_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: app_admins app_admins_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.app_admins
    ADD CONSTRAINT app_admins_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: approvals approvals_decided_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.approvals
    ADD CONSTRAINT approvals_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.profiles(id);


--
-- Name: approvals approvals_post_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.approvals
    ADD CONSTRAINT approvals_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: approvals approvals_requested_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.approvals
    ADD CONSTRAINT approvals_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.profiles(id);


--
-- Name: approvals approvals_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.approvals
    ADD CONSTRAINT approvals_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: auto_reply_events auto_reply_events_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_events
    ADD CONSTRAINT auto_reply_events_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: auto_reply_events auto_reply_events_rule_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_events
    ADD CONSTRAINT auto_reply_events_rule_id_fkey FOREIGN KEY (rule_id) REFERENCES public.auto_reply_rules(id) ON DELETE SET NULL;


--
-- Name: auto_reply_events auto_reply_events_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_events
    ADD CONSTRAINT auto_reply_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: auto_reply_rules auto_reply_rules_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_rules
    ADD CONSTRAINT auto_reply_rules_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: auto_reply_rules auto_reply_rules_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_rules
    ADD CONSTRAINT auto_reply_rules_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: auto_reply_rules auto_reply_rules_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_rules
    ADD CONSTRAINT auto_reply_rules_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: auto_reply_settings auto_reply_settings_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.auto_reply_settings
    ADD CONSTRAINT auto_reply_settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: channel_identities channel_identities_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: channel_identities channel_identities_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: channel_messages channel_messages_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_messages
    ADD CONSTRAINT channel_messages_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: channel_messages channel_messages_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_messages
    ADD CONSTRAINT channel_messages_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: channel_posts channel_posts_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_posts
    ADD CONSTRAINT channel_posts_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: channel_posts channel_posts_post_target_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_posts
    ADD CONSTRAINT channel_posts_post_target_id_fkey FOREIGN KEY (post_target_id) REFERENCES public.post_targets(id) ON DELETE SET NULL;


--
-- Name: channel_posts channel_posts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_posts
    ADD CONSTRAINT channel_posts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: channel_stats channel_stats_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_stats
    ADD CONSTRAINT channel_stats_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: channel_stats_history channel_stats_history_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_stats_history
    ADD CONSTRAINT channel_stats_history_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: channel_tokens channel_tokens_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.channel_tokens
    ADD CONSTRAINT channel_tokens_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: comment_posts comment_posts_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comment_posts
    ADD CONSTRAINT comment_posts_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: comment_posts comment_posts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comment_posts
    ADD CONSTRAINT comment_posts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: comments comments_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: comments comments_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: community_reads community_reads_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.community_reads
    ADD CONSTRAINT community_reads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: community_reads community_reads_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.community_reads
    ADD CONSTRAINT community_reads_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: connected_channels connected_channels_connected_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.connected_channels
    ADD CONSTRAINT connected_channels_connected_by_fkey FOREIGN KEY (connected_by) REFERENCES public.profiles(id);


--
-- Name: connected_channels connected_channels_parent_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.connected_channels
    ADD CONSTRAINT connected_channels_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.connected_channels(id) ON DELETE SET NULL;


--
-- Name: connected_channels connected_channels_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.connected_channels
    ADD CONSTRAINT connected_channels_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: content_bank_folders content_bank_folders_bank_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_folders
    ADD CONSTRAINT content_bank_folders_bank_id_fkey FOREIGN KEY (bank_id) REFERENCES public.content_banks(id) ON DELETE CASCADE;


--
-- Name: content_bank_folders content_bank_folders_parent_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_folders
    ADD CONSTRAINT content_bank_folders_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.content_bank_folders(id) ON DELETE CASCADE;


--
-- Name: content_bank_folders content_bank_folders_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_folders
    ADD CONSTRAINT content_bank_folders_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: content_bank_items content_bank_items_bank_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_bank_id_fkey FOREIGN KEY (bank_id) REFERENCES public.content_banks(id) ON DELETE CASCADE;


--
-- Name: content_bank_items content_bank_items_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: content_bank_items content_bank_items_folder_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_folder_id_fkey FOREIGN KEY (folder_id) REFERENCES public.content_bank_folders(id) ON DELETE SET NULL;


--
-- Name: content_bank_items content_bank_items_media_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_media_id_fkey FOREIGN KEY (media_id) REFERENCES public.media_assets(id) ON DELETE CASCADE;


--
-- Name: content_bank_items content_bank_items_source_post_target_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_source_post_target_id_fkey FOREIGN KEY (source_post_target_id) REFERENCES public.post_targets(id) ON DELETE SET NULL;


--
-- Name: content_bank_items content_bank_items_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_bank_items
    ADD CONSTRAINT content_bank_items_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: content_banks content_banks_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_banks
    ADD CONSTRAINT content_banks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: content_banks content_banks_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.content_banks
    ADD CONSTRAINT content_banks_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: conversations conversations_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: conversations conversations_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: design_renders design_renders_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.design_renders
    ADD CONSTRAINT design_renders_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: invites invites_invited_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.profiles(id);


--
-- Name: invites invites_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.invites
    ADD CONSTRAINT invites_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: library_items library_items_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.library_items
    ADD CONSTRAINT library_items_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_blocks link_blocks_media2_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_blocks
    ADD CONSTRAINT link_blocks_media2_id_fkey FOREIGN KEY (media2_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;


--
-- Name: link_blocks link_blocks_media_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_blocks
    ADD CONSTRAINT link_blocks_media_id_fkey FOREIGN KEY (media_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;


--
-- Name: link_blocks link_blocks_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_blocks
    ADD CONSTRAINT link_blocks_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE CASCADE;


--
-- Name: link_blocks link_blocks_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_blocks
    ADD CONSTRAINT link_blocks_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_events link_events_block_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_events
    ADD CONSTRAINT link_events_block_id_fkey FOREIGN KEY (block_id) REFERENCES public.link_blocks(id) ON DELETE SET NULL;


--
-- Name: link_events link_events_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_events
    ADD CONSTRAINT link_events_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE CASCADE;


--
-- Name: link_events link_events_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_events
    ADD CONSTRAINT link_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_files link_files_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_files
    ADD CONSTRAINT link_files_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: link_files link_files_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_files
    ADD CONSTRAINT link_files_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_orders link_orders_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_orders
    ADD CONSTRAINT link_orders_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE SET NULL;


--
-- Name: link_orders link_orders_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_orders
    ADD CONSTRAINT link_orders_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_page_releases link_page_releases_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_page_releases
    ADD CONSTRAINT link_page_releases_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE CASCADE;


--
-- Name: link_page_releases link_page_releases_published_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_page_releases
    ADD CONSTRAINT link_page_releases_published_by_fkey FOREIGN KEY (published_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: link_page_releases link_page_releases_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_page_releases
    ADD CONSTRAINT link_page_releases_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_pages link_pages_avatar_media_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_pages
    ADD CONSTRAINT link_pages_avatar_media_id_fkey FOREIGN KEY (avatar_media_id) REFERENCES public.media_assets(id) ON DELETE SET NULL;


--
-- Name: link_pages link_pages_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_pages
    ADD CONSTRAINT link_pages_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: link_pages link_pages_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_pages
    ADD CONSTRAINT link_pages_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_stats_daily link_stats_daily_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_daily
    ADD CONSTRAINT link_stats_daily_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE CASCADE;


--
-- Name: link_stats_daily link_stats_daily_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_daily
    ADD CONSTRAINT link_stats_daily_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_stats_dims link_stats_dims_page_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_dims
    ADD CONSTRAINT link_stats_dims_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.link_pages(id) ON DELETE CASCADE;


--
-- Name: link_stats_dims link_stats_dims_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_stats_dims
    ADD CONSTRAINT link_stats_dims_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: link_templates link_templates_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_templates
    ADD CONSTRAINT link_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: link_templates link_templates_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.link_templates
    ADD CONSTRAINT link_templates_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_confirmations mcp_confirmations_key_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_confirmations
    ADD CONSTRAINT mcp_confirmations_key_id_fkey FOREIGN KEY (key_id) REFERENCES public.workspace_api_keys(id) ON DELETE CASCADE;


--
-- Name: mcp_confirmations mcp_confirmations_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_confirmations
    ADD CONSTRAINT mcp_confirmations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: mcp_logs mcp_logs_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.mcp_logs
    ADD CONSTRAINT mcp_logs_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: media_assets media_assets_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_assets
    ADD CONSTRAINT media_assets_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.profiles(id);


--
-- Name: media_assets media_assets_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_assets
    ADD CONSTRAINT media_assets_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: media_integrations media_integrations_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_integrations
    ADD CONSTRAINT media_integrations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: media_uploads media_uploads_media_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_uploads
    ADD CONSTRAINT media_uploads_media_id_fkey FOREIGN KEY (media_id) REFERENCES public.media_assets(id) ON DELETE CASCADE;


--
-- Name: media_uploads media_uploads_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.media_uploads
    ADD CONSTRAINT media_uploads_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: member_account_grants member_account_grants_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.member_account_grants
    ADD CONSTRAINT member_account_grants_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: member_account_grants member_account_grants_member_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.member_account_grants
    ADD CONSTRAINT member_account_grants_member_id_fkey FOREIGN KEY (member_id) REFERENCES public.workspace_members(id) ON DELETE CASCADE;


--
-- Name: member_channel_grants member_channel_grants_member_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.member_channel_grants
    ADD CONSTRAINT member_channel_grants_member_id_fkey FOREIGN KEY (member_id) REFERENCES public.workspace_members(id) ON DELETE CASCADE;


--
-- Name: messages messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_post_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: notion_connections notion_connections_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: notion_connections notion_connections_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: notion_imports notion_imports_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_imports
    ADD CONSTRAINT notion_imports_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: notion_imports notion_imports_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.notion_imports
    ADD CONSTRAINT notion_imports_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: oauth_codes oauth_codes_client_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: oauth_codes oauth_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: oauth_codes oauth_codes_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_codes
    ADD CONSTRAINT oauth_codes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_client_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_key_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_key_id_fkey FOREIGN KEY (key_id) REFERENCES public.workspace_api_keys(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: oauth_grants oauth_grants_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_grants
    ADD CONSTRAINT oauth_grants_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: oauth_states oauth_states_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_states
    ADD CONSTRAINT oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: oauth_states oauth_states_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.oauth_states
    ADD CONSTRAINT oauth_states_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: platform_comments platform_comments_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.platform_comments
    ADD CONSTRAINT platform_comments_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE SET NULL;


--
-- Name: platform_comments platform_comments_post_target_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.platform_comments
    ADD CONSTRAINT platform_comments_post_target_id_fkey FOREIGN KEY (post_target_id) REFERENCES public.post_targets(id) ON DELETE CASCADE;


--
-- Name: platform_comments platform_comments_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.platform_comments
    ADD CONSTRAINT platform_comments_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: post_media post_media_media_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_media
    ADD CONSTRAINT post_media_media_id_fkey FOREIGN KEY (media_id) REFERENCES public.media_assets(id) ON DELETE CASCADE;


--
-- Name: post_media post_media_post_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_media
    ADD CONSTRAINT post_media_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: post_sources post_sources_post_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_sources
    ADD CONSTRAINT post_sources_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: post_sources post_sources_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_sources
    ADD CONSTRAINT post_sources_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: post_stats post_stats_post_target_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_stats
    ADD CONSTRAINT post_stats_post_target_id_fkey FOREIGN KEY (post_target_id) REFERENCES public.post_targets(id) ON DELETE CASCADE;


--
-- Name: post_targets post_targets_channel_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_targets
    ADD CONSTRAINT post_targets_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.connected_channels(id) ON DELETE CASCADE;


--
-- Name: post_targets post_targets_post_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.post_targets
    ADD CONSTRAINT post_targets_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: posts posts_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: posts posts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: premium_handles premium_handles_held_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.premium_handles
    ADD CONSTRAINT premium_handles_held_by_fkey FOREIGN KEY (held_by) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: premium_handles premium_handles_sold_to_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.premium_handles
    ADD CONSTRAINT premium_handles_sold_to_fkey FOREIGN KEY (sold_to) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: profiles profiles_active_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_active_workspace_id_fkey FOREIGN KEY (active_workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: push_tokens push_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.push_tokens
    ADD CONSTRAINT push_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: push_tokens push_tokens_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.push_tokens
    ADD CONSTRAINT push_tokens_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: report_messages report_messages_report_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.report_messages
    ADD CONSTRAINT report_messages_report_id_fkey FOREIGN KEY (report_id) REFERENCES public.reports(id) ON DELETE CASCADE;


--
-- Name: reports reports_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: reports reports_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL;


--
-- Name: seller_accounts seller_accounts_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.seller_accounts
    ADD CONSTRAINT seller_accounts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: sheets_connections sheets_connections_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_connections
    ADD CONSTRAINT sheets_connections_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: sheets_connections sheets_connections_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_connections
    ADD CONSTRAINT sheets_connections_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: sheets_imports sheets_imports_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_imports
    ADD CONSTRAINT sheets_imports_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: sheets_imports sheets_imports_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.sheets_imports
    ADD CONSTRAINT sheets_imports_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: subscriptions subscriptions_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.subscriptions
    ADD CONSTRAINT subscriptions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: usage_counters usage_counters_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.usage_counters
    ADD CONSTRAINT usage_counters_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: web_popup_seen web_popup_seen_popup_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.web_popup_seen
    ADD CONSTRAINT web_popup_seen_popup_id_fkey FOREIGN KEY (popup_id) REFERENCES public.web_popups(id) ON DELETE CASCADE;


--
-- Name: web_popup_seen web_popup_seen_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.web_popup_seen
    ADD CONSTRAINT web_popup_seen_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: web_popups web_popups_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.web_popups
    ADD CONSTRAINT web_popups_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: workspace_ai_providers workspace_ai_providers_updated_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_ai_providers
    ADD CONSTRAINT workspace_ai_providers_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: workspace_ai_providers workspace_ai_providers_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_ai_providers
    ADD CONSTRAINT workspace_ai_providers_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_api_keys workspace_api_keys_created_by_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_api_keys
    ADD CONSTRAINT workspace_api_keys_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: workspace_api_keys workspace_api_keys_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_api_keys
    ADD CONSTRAINT workspace_api_keys_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspace_members workspace_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: workspace_members workspace_members_workspace_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspace_members
    ADD CONSTRAINT workspace_members_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE;


--
-- Name: workspaces workspaces_owner_id_fkey; Type: FK CONSTRAINT; Schema: public
--

ALTER TABLE ONLY public.workspaces
    ADD CONSTRAINT workspaces_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.profiles(id);


--
-- Name: member_account_grants acct_grants_member_read; Type: POLICY; Schema: public
--

CREATE POLICY acct_grants_member_read ON public.member_account_grants FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_account_grants.member_id) AND public.is_workspace_member(m.workspace_id)))));


--
-- Name: member_account_grants acct_grants_owner_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY acct_grants_owner_admin_write ON public.member_account_grants TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_account_grants.member_id) AND ((public.workspace_role(m.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (m.workspace_id IN ( SELECT workspaces.id
           FROM public.workspaces
          WHERE (workspaces.owner_id = auth.uid())))))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_account_grants.member_id) AND ((public.workspace_role(m.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (m.workspace_id IN ( SELECT workspaces.id
           FROM public.workspaces
          WHERE (workspaces.owner_id = auth.uid()))))))));


--
-- Name: ai_usage_events ai_events_member_read; Type: POLICY; Schema: public
--

CREATE POLICY ai_events_member_read ON public.ai_usage_events FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = ai_usage_events.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: ai_reply_drafts; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.ai_reply_drafts ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_reply_drafts ai_reply_drafts_read; Type: POLICY; Schema: public
--

CREATE POLICY ai_reply_drafts_read ON public.ai_reply_drafts FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: ai_reply_settings; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.ai_reply_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_reply_settings ai_reply_settings_read; Type: POLICY; Schema: public
--

CREATE POLICY ai_reply_settings_read ON public.ai_reply_settings FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: ai_usage_events; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.ai_usage_events ENABLE ROW LEVEL SECURITY;

--
-- Name: announcement_reads; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;

--
-- Name: announcement_reads announcement_reads_owner; Type: POLICY; Schema: public
--

CREATE POLICY announcement_reads_owner ON public.announcement_reads TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: announcements; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;

--
-- Name: announcements announcements_read; Type: POLICY; Schema: public
--

CREATE POLICY announcements_read ON public.announcements FOR SELECT TO authenticated USING (true);


--
-- Name: app_admins; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.app_admins ENABLE ROW LEVEL SECURITY;

--
-- Name: approvals; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.approvals ENABLE ROW LEVEL SECURITY;

--
-- Name: approvals approvals_member_create; Type: POLICY; Schema: public
--

CREATE POLICY approvals_member_create ON public.approvals FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: approvals approvals_member_read; Type: POLICY; Schema: public
--

CREATE POLICY approvals_member_read ON public.approvals FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: approvals approvals_owner_admin_decide; Type: POLICY; Schema: public
--

CREATE POLICY approvals_owner_admin_decide ON public.approvals FOR UPDATE TO authenticated USING ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))) WITH CHECK ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])));


--
-- Name: auto_reply_events; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.auto_reply_events ENABLE ROW LEVEL SECURITY;

--
-- Name: auto_reply_events auto_reply_events_read; Type: POLICY; Schema: public
--

CREATE POLICY auto_reply_events_read ON public.auto_reply_events FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: auto_reply_rules; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.auto_reply_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: auto_reply_rules auto_reply_rules_read; Type: POLICY; Schema: public
--

CREATE POLICY auto_reply_rules_read ON public.auto_reply_rules FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: auto_reply_rules auto_reply_rules_write; Type: POLICY; Schema: public
--

CREATE POLICY auto_reply_rules_write ON public.auto_reply_rules TO authenticated USING ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))) WITH CHECK ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])));


--
-- Name: auto_reply_settings; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.auto_reply_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: auto_reply_settings auto_reply_settings_read; Type: POLICY; Schema: public
--

CREATE POLICY auto_reply_settings_read ON public.auto_reply_settings FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: auto_reply_settings auto_reply_settings_write; Type: POLICY; Schema: public
--

CREATE POLICY auto_reply_settings_write ON public.auto_reply_settings TO authenticated USING ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))) WITH CHECK ((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])));


--
-- Name: billing_events; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.billing_events ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_alerts_sent; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_alerts_sent ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_identities; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_identities ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_messages; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_posts; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_posts ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_posts channel_posts_member_read; Type: POLICY; Schema: public
--

CREATE POLICY channel_posts_member_read ON public.channel_posts FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: channel_stats; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_stats ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_stats_history; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_stats_history ENABLE ROW LEVEL SECURITY;

--
-- Name: channel_stats_history channel_stats_history_member_read; Type: POLICY; Schema: public
--

CREATE POLICY channel_stats_history_member_read ON public.channel_stats_history FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: channel_stats channel_stats_member_read; Type: POLICY; Schema: public
--

CREATE POLICY channel_stats_member_read ON public.channel_stats FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: channel_tokens; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.channel_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: connected_channels channels_member_read; Type: POLICY; Schema: public
--

CREATE POLICY channels_member_read ON public.connected_channels FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: connected_channels channels_owner_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY channels_owner_admin_write ON public.connected_channels TO authenticated USING (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid()))))) WITH CHECK (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid())))));


--
-- Name: comment_posts; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.comment_posts ENABLE ROW LEVEL SECURITY;

--
-- Name: comment_posts comment_posts_member_read; Type: POLICY; Schema: public
--

CREATE POLICY comment_posts_member_read ON public.comment_posts FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = comment_posts.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: comments; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

--
-- Name: comments comments_member_read; Type: POLICY; Schema: public
--

CREATE POLICY comments_member_read ON public.comments FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = comments.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: community_reads; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.community_reads ENABLE ROW LEVEL SECURITY;

--
-- Name: community_reads community_reads_own; Type: POLICY; Schema: public
--

CREATE POLICY community_reads_own ON public.community_reads TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: connected_channels; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.connected_channels ENABLE ROW LEVEL SECURITY;

--
-- Name: content_bank_folders; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.content_bank_folders ENABLE ROW LEVEL SECURITY;

--
-- Name: content_bank_folders content_bank_folders_member_delete; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_folders_member_delete ON public.content_bank_folders FOR DELETE TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_folders content_bank_folders_member_insert; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_folders_member_insert ON public.content_bank_folders FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_folders content_bank_folders_member_read; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_folders_member_read ON public.content_bank_folders FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_folders content_bank_folders_member_update; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_folders_member_update ON public.content_bank_folders FOR UPDATE TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_items; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.content_bank_items ENABLE ROW LEVEL SECURITY;

--
-- Name: content_bank_items content_bank_items_member_delete; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_items_member_delete ON public.content_bank_items FOR DELETE TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_items content_bank_items_member_insert; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_items_member_insert ON public.content_bank_items FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_items content_bank_items_member_read; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_items_member_read ON public.content_bank_items FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_bank_items content_bank_items_member_update; Type: POLICY; Schema: public
--

CREATE POLICY content_bank_items_member_update ON public.content_bank_items FOR UPDATE TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: content_banks; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.content_banks ENABLE ROW LEVEL SECURITY;

--
-- Name: content_banks content_banks_member_delete; Type: POLICY; Schema: public
--

CREATE POLICY content_banks_member_delete ON public.content_banks FOR DELETE TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_banks content_banks_member_insert; Type: POLICY; Schema: public
--

CREATE POLICY content_banks_member_insert ON public.content_banks FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: content_banks content_banks_member_read; Type: POLICY; Schema: public
--

CREATE POLICY content_banks_member_read ON public.content_banks FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: content_banks content_banks_member_update; Type: POLICY; Schema: public
--

CREATE POLICY content_banks_member_update ON public.content_banks FOR UPDATE TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: conversations; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: conversations conversations_member_read; Type: POLICY; Schema: public
--

CREATE POLICY conversations_member_read ON public.conversations FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = conversations.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: design_renders; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.design_renders ENABLE ROW LEVEL SECURITY;

--
-- Name: draft_media; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.draft_media ENABLE ROW LEVEL SECURITY;

--
-- Name: member_channel_grants grants_member_read; Type: POLICY; Schema: public
--

CREATE POLICY grants_member_read ON public.member_channel_grants FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_channel_grants.member_id) AND public.is_workspace_member(m.workspace_id)))));


--
-- Name: member_channel_grants grants_owner_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY grants_owner_admin_write ON public.member_channel_grants TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_channel_grants.member_id) AND ((public.workspace_role(m.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (m.workspace_id IN ( SELECT workspaces.id
           FROM public.workspaces
          WHERE (workspaces.owner_id = auth.uid())))))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.id = member_channel_grants.member_id) AND ((public.workspace_role(m.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (m.workspace_id IN ( SELECT workspaces.id
           FROM public.workspaces
          WHERE (workspaces.owner_id = auth.uid()))))))));


--
-- Name: channel_messages inbox_member_read; Type: POLICY; Schema: public
--

CREATE POLICY inbox_member_read ON public.channel_messages FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: invites; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.invites ENABLE ROW LEVEL SECURITY;

--
-- Name: invites invites_member_read; Type: POLICY; Schema: public
--

CREATE POLICY invites_member_read ON public.invites FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: invites invites_owner_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY invites_owner_admin_write ON public.invites TO authenticated USING (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid()))))) WITH CHECK (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid())))));


--
-- Name: job_queue; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.job_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: library_items; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.library_items ENABLE ROW LEVEL SECURITY;

--
-- Name: library_items library_member_read; Type: POLICY; Schema: public
--

CREATE POLICY library_member_read ON public.library_items FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = library_items.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: library_items library_member_write; Type: POLICY; Schema: public
--

CREATE POLICY library_member_write ON public.library_items USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = library_items.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = library_items.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: link_blocks; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_blocks ENABLE ROW LEVEL SECURITY;

--
-- Name: link_blocks link_blocks_member_all; Type: POLICY; Schema: public
--

CREATE POLICY link_blocks_member_all ON public.link_blocks TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: link_events; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_events ENABLE ROW LEVEL SECURITY;

--
-- Name: link_events link_events_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_events_member_read ON public.link_events FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_files; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_files ENABLE ROW LEVEL SECURITY;

--
-- Name: link_files link_files_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_files_member_read ON public.link_files FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_orders; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: link_orders link_orders_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_orders_member_read ON public.link_orders FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_page_releases; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_page_releases ENABLE ROW LEVEL SECURITY;

--
-- Name: link_page_releases link_page_releases_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_page_releases_member_read ON public.link_page_releases FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_pages; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_pages ENABLE ROW LEVEL SECURITY;

--
-- Name: link_pages link_pages_member_all; Type: POLICY; Schema: public
--

CREATE POLICY link_pages_member_all ON public.link_pages TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: link_stats_daily; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_stats_daily ENABLE ROW LEVEL SECURITY;

--
-- Name: link_stats_daily link_stats_daily_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_stats_daily_member_read ON public.link_stats_daily FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_stats_dims; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_stats_dims ENABLE ROW LEVEL SECURITY;

--
-- Name: link_stats_dims link_stats_dims_member_read; Type: POLICY; Schema: public
--

CREATE POLICY link_stats_dims_member_read ON public.link_stats_dims FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_templates; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.link_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: link_templates link_templates_edit; Type: POLICY; Schema: public
--

CREATE POLICY link_templates_edit ON public.link_templates FOR UPDATE TO authenticated USING (public.is_workspace_member(workspace_id)) WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: link_templates link_templates_read; Type: POLICY; Schema: public
--

CREATE POLICY link_templates_read ON public.link_templates FOR SELECT TO authenticated, anon USING (((status = 'published'::text) OR public.is_workspace_member(workspace_id)));


--
-- Name: link_templates link_templates_remove; Type: POLICY; Schema: public
--

CREATE POLICY link_templates_remove ON public.link_templates FOR DELETE TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: link_templates link_templates_share; Type: POLICY; Schema: public
--

CREATE POLICY link_templates_share ON public.link_templates FOR INSERT TO authenticated WITH CHECK ((public.is_workspace_member(workspace_id) AND (created_by = auth.uid())));


--
-- Name: mcp_confirmations; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.mcp_confirmations ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_logs; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.mcp_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: media_assets; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;

--
-- Name: media_integrations; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.media_integrations ENABLE ROW LEVEL SECURITY;

--
-- Name: media_assets media_member_create; Type: POLICY; Schema: public
--

CREATE POLICY media_member_create ON public.media_assets FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: media_assets media_member_read; Type: POLICY; Schema: public
--

CREATE POLICY media_member_read ON public.media_assets FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: media_assets media_uploader_admin_delete; Type: POLICY; Schema: public
--

CREATE POLICY media_uploader_admin_delete ON public.media_assets FOR DELETE TO authenticated USING (((uploaded_by = auth.uid()) OR (public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))));


--
-- Name: media_uploads; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.media_uploads ENABLE ROW LEVEL SECURITY;

--
-- Name: media_uploads media_uploads_member_read; Type: POLICY; Schema: public
--

CREATE POLICY media_uploads_member_read ON public.media_uploads FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: member_account_grants; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.member_account_grants ENABLE ROW LEVEL SECURITY;

--
-- Name: member_channel_grants; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.member_channel_grants ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_members members_member_read; Type: POLICY; Schema: public
--

CREATE POLICY members_member_read ON public.workspace_members FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: workspace_members members_owner_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY members_owner_admin_write ON public.workspace_members TO authenticated USING (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid()))))) WITH CHECK (((public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (workspace_id IN ( SELECT workspaces.id
   FROM public.workspaces
  WHERE (workspaces.owner_id = auth.uid())))));


--
-- Name: messages; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

--
-- Name: messages messages_member_read; Type: POLICY; Schema: public
--

CREATE POLICY messages_member_read ON public.messages FOR SELECT USING ((EXISTS ( SELECT 1
   FROM (public.workspace_members m
     JOIN public.conversations c ON ((c.id = messages.conversation_id)))
  WHERE ((c.workspace_id = m.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: notifications; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications notifications_owner_all; Type: POLICY; Schema: public
--

CREATE POLICY notifications_owner_all ON public.notifications TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: notion_connections; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.notion_connections ENABLE ROW LEVEL SECURITY;

--
-- Name: notion_imports; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.notion_imports ENABLE ROW LEVEL SECURITY;

--
-- Name: notion_imports notion_imports_member_read; Type: POLICY; Schema: public
--

CREATE POLICY notion_imports_member_read ON public.notion_imports FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: oauth_clients; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.oauth_clients ENABLE ROW LEVEL SECURITY;

--
-- Name: oauth_codes; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.oauth_codes ENABLE ROW LEVEL SECURITY;

--
-- Name: oauth_grants; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.oauth_grants ENABLE ROW LEVEL SECURITY;

--
-- Name: oauth_states; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.oauth_states ENABLE ROW LEVEL SECURITY;

--
-- Name: media_integrations own integrations select; Type: POLICY; Schema: public
--

CREATE POLICY "own integrations select" ON public.media_integrations FOR SELECT USING ((auth.uid() = user_id));


--
-- Name: media_integrations own integrations write; Type: POLICY; Schema: public
--

CREATE POLICY "own integrations write" ON public.media_integrations USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));


--
-- Name: plan_limits; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.plan_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: plan_limits plan_limits_read; Type: POLICY; Schema: public
--

CREATE POLICY plan_limits_read ON public.plan_limits FOR SELECT TO authenticated USING (true);


--
-- Name: platform_comments; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.platform_comments ENABLE ROW LEVEL SECURITY;

--
-- Name: post_media; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.post_media ENABLE ROW LEVEL SECURITY;

--
-- Name: post_media post_media_member_read; Type: POLICY; Schema: public
--

CREATE POLICY post_media_member_read ON public.post_media FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_media.post_id) AND public.is_workspace_member(p.workspace_id)))));


--
-- Name: post_media post_media_member_write; Type: POLICY; Schema: public
--

CREATE POLICY post_media_member_write ON public.post_media TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_media.post_id) AND public.is_workspace_member(p.workspace_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_media.post_id) AND public.is_workspace_member(p.workspace_id)))));


--
-- Name: post_sources; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.post_sources ENABLE ROW LEVEL SECURITY;

--
-- Name: post_sources post_sources_member_read; Type: POLICY; Schema: public
--

CREATE POLICY post_sources_member_read ON public.post_sources FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: post_stats; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.post_stats ENABLE ROW LEVEL SECURITY;

--
-- Name: post_targets; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.post_targets ENABLE ROW LEVEL SECURITY;

--
-- Name: posts; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

--
-- Name: posts posts_creator_admin_delete; Type: POLICY; Schema: public
--

CREATE POLICY posts_creator_admin_delete ON public.posts FOR DELETE TO authenticated USING (((created_by = auth.uid()) OR (public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))));


--
-- Name: posts posts_creator_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY posts_creator_admin_write ON public.posts FOR UPDATE TO authenticated USING (((created_by = auth.uid()) OR (public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])))) WITH CHECK (((created_by = auth.uid()) OR (public.workspace_role(workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))));


--
-- Name: posts posts_member_create; Type: POLICY; Schema: public
--

CREATE POLICY posts_member_create ON public.posts FOR INSERT TO authenticated WITH CHECK (public.is_workspace_member(workspace_id));


--
-- Name: posts posts_member_read; Type: POLICY; Schema: public
--

CREATE POLICY posts_member_read ON public.posts FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: premium_handles; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.premium_handles ENABLE ROW LEVEL SECURITY;

--
-- Name: premium_handles premium_handles_for_sale; Type: POLICY; Schema: public
--

CREATE POLICY premium_handles_for_sale ON public.premium_handles FOR SELECT TO authenticated, anon USING ((status = ANY (ARRAY['available'::text, 'held'::text])));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_self_all; Type: POLICY; Schema: public
--

CREATE POLICY profiles_self_all ON public.profiles TO authenticated USING ((id = auth.uid())) WITH CHECK ((id = auth.uid()));


--
-- Name: profiles profiles_teammates_read; Type: POLICY; Schema: public
--

CREATE POLICY profiles_teammates_read ON public.profiles FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM (public.workspace_members m1
     JOIN public.workspace_members m2 ON ((m1.workspace_id = m2.workspace_id)))
  WHERE ((m1.user_id = auth.uid()) AND (m1.status = 'active'::public.member_status) AND (m2.user_id = profiles.id) AND (m2.status = 'active'::public.member_status)))));


--
-- Name: provider_daily_limits; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.provider_daily_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: push_tokens push_admin_read; Type: POLICY; Schema: public
--

CREATE POLICY push_admin_read ON public.push_tokens FOR SELECT TO authenticated USING (public.is_app_admin());


--
-- Name: push_tokens push_owner_all; Type: POLICY; Schema: public
--

CREATE POLICY push_owner_all ON public.push_tokens TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: push_tokens; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.push_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: report_messages; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.report_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: report_messages report_messages_read; Type: POLICY; Schema: public
--

CREATE POLICY report_messages_read ON public.report_messages FOR SELECT TO authenticated USING ((public.is_app_admin() OR (EXISTS ( SELECT 1
   FROM public.reports r
  WHERE ((r.id = report_messages.report_id) AND (r.user_id = auth.uid()))))));


--
-- Name: report_messages report_messages_write; Type: POLICY; Schema: public
--

CREATE POLICY report_messages_write ON public.report_messages FOR INSERT TO authenticated WITH CHECK ((((author = 'support'::text) AND public.is_app_admin()) OR ((author = 'user'::text) AND (EXISTS ( SELECT 1
   FROM public.reports r
  WHERE ((r.id = report_messages.report_id) AND (r.user_id = auth.uid()) AND (r.status = ANY (ARRAY['open'::text, 'triaged'::text]))))))));


--
-- Name: reports; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

--
-- Name: reports reports_admin_read; Type: POLICY; Schema: public
--

CREATE POLICY reports_admin_read ON public.reports FOR SELECT TO authenticated USING (public.is_app_admin());


--
-- Name: reports reports_admin_update; Type: POLICY; Schema: public
--

CREATE POLICY reports_admin_update ON public.reports FOR UPDATE TO authenticated USING (public.is_app_admin()) WITH CHECK (public.is_app_admin());


--
-- Name: reports reports_member_insert; Type: POLICY; Schema: public
--

CREATE POLICY reports_member_insert ON public.reports FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));


--
-- Name: reports reports_owner_read; Type: POLICY; Schema: public
--

CREATE POLICY reports_owner_read ON public.reports FOR SELECT TO authenticated USING (((user_id = auth.uid()) OR public.is_app_admin()));


--
-- Name: seller_accounts; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.seller_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: seller_accounts seller_accounts_member_read; Type: POLICY; Schema: public
--

CREATE POLICY seller_accounts_member_read ON public.seller_accounts FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: sheets_connections; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.sheets_connections ENABLE ROW LEVEL SECURITY;

--
-- Name: sheets_imports; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.sheets_imports ENABLE ROW LEVEL SECURITY;

--
-- Name: sheets_imports sheets_imports_member_read; Type: POLICY; Schema: public
--

CREATE POLICY sheets_imports_member_read ON public.sheets_imports FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: signup_blocked_domains; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.signup_blocked_domains ENABLE ROW LEVEL SECURITY;

--
-- Name: signup_rejections; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.signup_rejections ENABLE ROW LEVEL SECURITY;

--
-- Name: post_stats stats_member_read; Type: POLICY; Schema: public
--

CREATE POLICY stats_member_read ON public.post_stats FOR SELECT TO authenticated USING (public.is_workspace_member(workspace_id));


--
-- Name: subscriptions subs_member_read; Type: POLICY; Schema: public
--

CREATE POLICY subs_member_read ON public.subscriptions FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = subscriptions.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: subscriptions; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: post_targets targets_creator_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY targets_creator_admin_write ON public.post_targets TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_targets.post_id) AND ((p.created_by = auth.uid()) OR (public.workspace_role(p.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_targets.post_id) AND ((p.created_by = auth.uid()) OR (public.workspace_role(p.workspace_id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])))))));


--
-- Name: post_targets targets_member_create; Type: POLICY; Schema: public
--

CREATE POLICY targets_member_create ON public.post_targets FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_targets.post_id) AND public.is_workspace_member(p.workspace_id)))));


--
-- Name: post_targets targets_member_read; Type: POLICY; Schema: public
--

CREATE POLICY targets_member_read ON public.post_targets FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.posts p
  WHERE ((p.id = post_targets.post_id) AND public.is_workspace_member(p.workspace_id)))));


--
-- Name: usage_counters; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.usage_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: usage_counters usage_member_read; Type: POLICY; Schema: public
--

CREATE POLICY usage_member_read ON public.usage_counters FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = usage_counters.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: web_popup_seen; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.web_popup_seen ENABLE ROW LEVEL SECURITY;

--
-- Name: web_popup_seen web_popup_seen_insert; Type: POLICY; Schema: public
--

CREATE POLICY web_popup_seen_insert ON public.web_popup_seen FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));


--
-- Name: web_popup_seen web_popup_seen_read; Type: POLICY; Schema: public
--

CREATE POLICY web_popup_seen_read ON public.web_popup_seen FOR SELECT TO authenticated USING (((user_id = auth.uid()) OR public.is_app_admin()));


--
-- Name: web_popups; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.web_popups ENABLE ROW LEVEL SECURITY;

--
-- Name: web_popups web_popups_admin_write; Type: POLICY; Schema: public
--

CREATE POLICY web_popups_admin_write ON public.web_popups TO authenticated USING (public.is_app_admin()) WITH CHECK (public.is_app_admin());


--
-- Name: web_popups web_popups_read; Type: POLICY; Schema: public
--

CREATE POLICY web_popups_read ON public.web_popups FOR SELECT TO authenticated USING ((((starts_at <= now()) AND (ends_at > now())) OR public.is_app_admin()));


--
-- Name: platform_comments workspace members read comments; Type: POLICY; Schema: public
--

CREATE POLICY "workspace members read comments" ON public.platform_comments FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = platform_comments.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: platform_comments workspace members update replies; Type: POLICY; Schema: public
--

CREATE POLICY "workspace members update replies" ON public.platform_comments FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.workspace_members m
  WHERE ((m.workspace_id = platform_comments.workspace_id) AND (m.user_id = auth.uid()) AND (m.status = 'active'::public.member_status)))));


--
-- Name: workspace_ai_providers; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.workspace_ai_providers ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_api_keys; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.workspace_api_keys ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_members; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

--
-- Name: workspaces; Type: ROW SECURITY; Schema: public
--

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

--
-- Name: workspaces workspaces_member_read; Type: POLICY; Schema: public
--

CREATE POLICY workspaces_member_read ON public.workspaces FOR SELECT TO authenticated USING (((owner_id = auth.uid()) OR public.is_workspace_member(id)));


--
-- Name: workspaces workspaces_owner_admin_update; Type: POLICY; Schema: public
--

CREATE POLICY workspaces_owner_admin_update ON public.workspaces FOR UPDATE TO authenticated USING (((owner_id = auth.uid()) OR (public.workspace_role(id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])))) WITH CHECK (((owner_id = auth.uid()) OR (public.workspace_role(id) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role]))));


--
-- Name: workspaces workspaces_owner_create; Type: POLICY; Schema: public
--

CREATE POLICY workspaces_owner_create ON public.workspaces FOR INSERT TO authenticated WITH CHECK ((owner_id = auth.uid()));


--
-- Name: workspaces workspaces_owner_delete; Type: POLICY; Schema: public
--

CREATE POLICY workspaces_owner_delete ON public.workspaces FOR DELETE TO authenticated USING ((owner_id = auth.uid()));


--
-- Name: SCHEMA public; Type: ACL; Schema: -
--

GRANT USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT USAGE ON SCHEMA public TO supabase_auth_admin;


--
-- Name: FUNCTION accept_invite(p_token uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.accept_invite(p_token uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.accept_invite(p_token uuid) TO authenticated;
GRANT ALL ON FUNCTION public.accept_invite(p_token uuid) TO service_role;


--
-- Name: FUNCTION ai_consume_credits(p_workspace_id uuid, p_user_id uuid, p_action text, p_credits integer, p_request_id text, p_model text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.ai_consume_credits(p_workspace_id uuid, p_user_id uuid, p_action text, p_credits integer, p_request_id text, p_model text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ai_consume_credits(p_workspace_id uuid, p_user_id uuid, p_action text, p_credits integer, p_request_id text, p_model text) TO service_role;


--
-- Name: FUNCTION ai_provider_for_workspace(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.ai_provider_for_workspace(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ai_provider_for_workspace(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION ai_refund_credits(p_request_id text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.ai_refund_credits(p_request_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ai_refund_credits(p_request_id text) TO service_role;


--
-- Name: FUNCTION analytics_interval_minutes(p_provider text, p_full boolean); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.analytics_interval_minutes(p_provider text, p_full boolean) TO anon;
GRANT ALL ON FUNCTION public.analytics_interval_minutes(p_provider text, p_full boolean) TO authenticated;
GRANT ALL ON FUNCTION public.analytics_interval_minutes(p_provider text, p_full boolean) TO service_role;


--
-- Name: FUNCTION billing_add_ai_generation(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.billing_add_ai_generation(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_add_ai_generation(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION billing_count_post(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.billing_count_post() TO authenticated;
GRANT ALL ON FUNCTION public.billing_count_post() TO service_role;


--
-- Name: FUNCTION bump_updated_at(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.bump_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.bump_updated_at() TO service_role;


--
-- Name: FUNCTION cancel_invite(p_invite_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.cancel_invite(p_invite_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_invite(p_invite_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_invite(p_invite_id uuid) TO service_role;


--
-- Name: FUNCTION channel_alert_recipients(p_ws uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_alert_recipients(p_ws uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_alert_recipients(p_ws uuid) TO service_role;


--
-- Name: FUNCTION channel_alerts_due(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_alerts_due() FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_alerts_due() TO service_role;


--
-- Name: FUNCTION channel_daily_next_slot(p_channel_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_daily_next_slot(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_daily_next_slot(p_channel_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.channel_daily_next_slot(p_channel_id uuid) TO service_role;


--
-- Name: FUNCTION channel_daily_remaining(p_channel_id uuid, p_provider public.provider_key); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_daily_remaining(p_channel_id uuid, p_provider public.provider_key) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_daily_remaining(p_channel_id uuid, p_provider public.provider_key) TO authenticated;
GRANT ALL ON FUNCTION public.channel_daily_remaining(p_channel_id uuid, p_provider public.provider_key) TO service_role;


--
-- Name: FUNCTION channel_health(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_health(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_health(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.channel_health(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION channel_pool(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_pool(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_pool(p_workspace_id uuid) TO postgres;
GRANT ALL ON FUNCTION public.channel_pool(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.channel_pool(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION channel_purge_counts(p_channel uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.channel_purge_counts(p_channel uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.channel_purge_counts(p_channel uuid) TO postgres;
GRANT ALL ON FUNCTION public.channel_purge_counts(p_channel uuid) TO service_role;


--
-- Name: FUNCTION channel_slot(p_channel uuid); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.channel_slot(p_channel uuid) TO postgres;
GRANT ALL ON FUNCTION public.channel_slot(p_channel uuid) TO anon;
GRANT ALL ON FUNCTION public.channel_slot(p_channel uuid) TO authenticated;
GRANT ALL ON FUNCTION public.channel_slot(p_channel uuid) TO service_role;


--
-- Name: TABLE job_queue; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.job_queue TO anon;
GRANT ALL ON TABLE public.job_queue TO authenticated;
GRANT ALL ON TABLE public.job_queue TO service_role;


--
-- Name: FUNCTION claim_job(worker_id text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.claim_job(worker_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_job(worker_id text) TO service_role;


--
-- Name: FUNCTION claim_token_refresh(p_channel_id uuid, p_seconds integer); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.claim_token_refresh(p_channel_id uuid, p_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_token_refresh(p_channel_id uuid, p_seconds integer) TO service_role;


--
-- Name: FUNCTION clear_billing_on_demotion(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.clear_billing_on_demotion() TO anon;
GRANT ALL ON FUNCTION public.clear_billing_on_demotion() TO authenticated;
GRANT ALL ON FUNCTION public.clear_billing_on_demotion() TO service_role;


--
-- Name: FUNCTION comment_set_status(p_comments uuid[], p_status text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.comment_set_status(p_comments uuid[], p_status text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.comment_set_status(p_comments uuid[], p_status text) TO postgres;
GRANT ALL ON FUNCTION public.comment_set_status(p_comments uuid[], p_status text) TO anon;
GRANT ALL ON FUNCTION public.comment_set_status(p_comments uuid[], p_status text) TO authenticated;
GRANT ALL ON FUNCTION public.comment_set_status(p_comments uuid[], p_status text) TO service_role;


--
-- Name: FUNCTION comments_auto_handle(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.comments_auto_handle() TO postgres;
GRANT ALL ON FUNCTION public.comments_auto_handle() TO anon;
GRANT ALL ON FUNCTION public.comments_auto_handle() TO authenticated;
GRANT ALL ON FUNCTION public.comments_auto_handle() TO service_role;


--
-- Name: FUNCTION community_mark_seen(p_workspace uuid, p_section text); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.community_mark_seen(p_workspace uuid, p_section text) TO postgres;
GRANT ALL ON FUNCTION public.community_mark_seen(p_workspace uuid, p_section text) TO anon;
GRANT ALL ON FUNCTION public.community_mark_seen(p_workspace uuid, p_section text) TO authenticated;
GRANT ALL ON FUNCTION public.community_mark_seen(p_workspace uuid, p_section text) TO service_role;


--
-- Name: FUNCTION community_unseen(p_workspace uuid); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.community_unseen(p_workspace uuid) TO postgres;
GRANT ALL ON FUNCTION public.community_unseen(p_workspace uuid) TO anon;
GRANT ALL ON FUNCTION public.community_unseen(p_workspace uuid) TO authenticated;
GRANT ALL ON FUNCTION public.community_unseen(p_workspace uuid) TO service_role;


--
-- Name: FUNCTION complete_job(job_id bigint, ok boolean, err text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.complete_job(job_id bigint, ok boolean, err text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.complete_job(job_id bigint, ok boolean, err text) TO service_role;


--
-- Name: FUNCTION content_bank_default(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.content_bank_default(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.content_bank_default(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.content_bank_default(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION content_bank_folder_check(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.content_bank_folder_check() TO anon;
GRANT ALL ON FUNCTION public.content_bank_folder_check() TO authenticated;
GRANT ALL ON FUNCTION public.content_bank_folder_check() TO service_role;


--
-- Name: FUNCTION content_bank_import_candidates(p_workspace_id uuid, p_limit integer); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.content_bank_import_candidates(p_workspace_id uuid, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.content_bank_import_candidates(p_workspace_id uuid, p_limit integer) TO service_role;


--
-- Name: FUNCTION content_bank_item_check(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.content_bank_item_check() TO anon;
GRANT ALL ON FUNCTION public.content_bank_item_check() TO authenticated;
GRANT ALL ON FUNCTION public.content_bank_item_check() TO service_role;


--
-- Name: FUNCTION content_bank_search(p_workspace_id uuid, p_query text, p_limit integer, p_bank_id uuid); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.content_bank_search(p_workspace_id uuid, p_query text, p_limit integer, p_bank_id uuid) TO anon;
GRANT ALL ON FUNCTION public.content_bank_search(p_workspace_id uuid, p_query text, p_limit integer, p_bank_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.content_bank_search(p_workspace_id uuid, p_query text, p_limit integer, p_bank_id uuid) TO service_role;


--
-- Name: TABLE invites; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.invites TO anon;
GRANT ALL ON TABLE public.invites TO authenticated;
GRANT ALL ON TABLE public.invites TO service_role;


--
-- Name: FUNCTION create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]) TO postgres;
GRANT ALL ON FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]) TO anon;
GRANT ALL ON FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]) TO authenticated;
GRANT ALL ON FUNCTION public.create_invite(p_workspace_id uuid, p_email text, p_role public.team_role, p_all_channels boolean, p_providers public.provider_key[]) TO service_role;


--
-- Name: FUNCTION defer_job(p_job_id bigint, p_run_at timestamp with time zone); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.defer_job(p_job_id bigint, p_run_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.defer_job(p_job_id bigint, p_run_at timestamp with time zone) TO service_role;


--
-- Name: FUNCTION enforce_channel_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_channel_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_channel_limit() TO service_role;


--
-- Name: FUNCTION enforce_content_bank_count(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_content_bank_count() TO anon;
GRANT ALL ON FUNCTION public.enforce_content_bank_count() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_content_bank_count() TO service_role;


--
-- Name: FUNCTION enforce_content_bank_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_content_bank_limit() TO anon;
GRANT ALL ON FUNCTION public.enforce_content_bank_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_content_bank_limit() TO service_role;


--
-- Name: FUNCTION enforce_daily_post_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_daily_post_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_daily_post_limit() TO service_role;


--
-- Name: FUNCTION enforce_link_block_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_link_block_limit() TO anon;
GRANT ALL ON FUNCTION public.enforce_link_block_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_link_block_limit() TO service_role;


--
-- Name: FUNCTION enforce_link_page_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_link_page_limit() TO anon;
GRANT ALL ON FUNCTION public.enforce_link_page_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_link_page_limit() TO service_role;


--
-- Name: FUNCTION enforce_scheduled_post_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_scheduled_post_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_scheduled_post_limit() TO service_role;


--
-- Name: FUNCTION enforce_seat_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_seat_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_seat_limit() TO service_role;


--
-- Name: FUNCTION enforce_single_open_report(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_single_open_report() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_single_open_report() TO service_role;


--
-- Name: FUNCTION enforce_watermark_required(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_watermark_required() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_watermark_required() TO service_role;


--
-- Name: FUNCTION enforce_workspace_limit(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enforce_workspace_limit() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_workspace_limit() TO service_role;


--
-- Name: FUNCTION enqueue_analytics_refresh(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_analytics_refresh() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_analytics_refresh() TO service_role;


--
-- Name: FUNCTION enqueue_auto_reply(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enqueue_auto_reply() TO anon;
GRANT ALL ON FUNCTION public.enqueue_auto_reply() TO authenticated;
GRANT ALL ON FUNCTION public.enqueue_auto_reply() TO service_role;


--
-- Name: FUNCTION enqueue_auto_reply_send(p_event uuid, p_kind text, p_payload jsonb, p_run_at timestamp with time zone); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_auto_reply_send(p_event uuid, p_kind text, p_payload jsonb, p_run_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_auto_reply_send(p_event uuid, p_kind text, p_payload jsonb, p_run_at timestamp with time zone) TO service_role;


--
-- Name: FUNCTION enqueue_daily_snapshots(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_daily_snapshots() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_daily_snapshots() TO service_role;


--
-- Name: FUNCTION enqueue_due_posts(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_due_posts() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_due_posts() TO service_role;


--
-- Name: FUNCTION enqueue_expiring_tokens(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_expiring_tokens() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_expiring_tokens() TO service_role;


--
-- Name: FUNCTION enqueue_hourly_follower_snapshots(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_hourly_follower_snapshots() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_hourly_follower_snapshots() TO service_role;


--
-- Name: FUNCTION enqueue_media_cleanup_on_post_delete(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enqueue_media_cleanup_on_post_delete() TO authenticated;
GRANT ALL ON FUNCTION public.enqueue_media_cleanup_on_post_delete() TO service_role;


--
-- Name: FUNCTION enqueue_remote_deletes_after(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enqueue_remote_deletes_after() TO postgres;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_after() TO anon;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_after() TO authenticated;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_after() TO service_role;


--
-- Name: FUNCTION enqueue_remote_deletes_on_post_delete(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enqueue_remote_deletes_on_post_delete() TO postgres;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_on_post_delete() TO anon;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_on_post_delete() TO authenticated;
GRANT ALL ON FUNCTION public.enqueue_remote_deletes_on_post_delete() TO service_role;


--
-- Name: FUNCTION enqueue_reply_comment(p_channel uuid, p_comment uuid, p_text text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_reply_comment(p_channel uuid, p_comment uuid, p_text text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_reply_comment(p_channel uuid, p_comment uuid, p_text text) TO postgres;
GRANT ALL ON FUNCTION public.enqueue_reply_comment(p_channel uuid, p_comment uuid, p_text text) TO service_role;


--
-- Name: FUNCTION enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text) TO postgres;
GRANT ALL ON FUNCTION public.enqueue_send_message(p_channel uuid, p_conversation uuid, p_text text) TO service_role;


--
-- Name: FUNCTION enqueue_target_job(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.enqueue_target_job() TO postgres;
GRANT ALL ON FUNCTION public.enqueue_target_job() TO anon;
GRANT ALL ON FUNCTION public.enqueue_target_job() TO authenticated;
GRANT ALL ON FUNCTION public.enqueue_target_job() TO service_role;


--
-- Name: FUNCTION enqueue_unified_sync(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_unified_sync() FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_unified_sync() TO postgres;
GRANT ALL ON FUNCTION public.enqueue_unified_sync() TO service_role;


--
-- Name: FUNCTION enqueue_unified_sync_on_demand(p_workspace uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.enqueue_unified_sync_on_demand(p_workspace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.enqueue_unified_sync_on_demand(p_workspace uuid) TO postgres;
GRANT ALL ON FUNCTION public.enqueue_unified_sync_on_demand(p_workspace uuid) TO service_role;


--
-- Name: FUNCTION get_publish_bundle(target_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.get_publish_bundle(target_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_publish_bundle(target_id uuid) TO service_role;


--
-- Name: FUNCTION guard_workspace_member_write(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.guard_workspace_member_write() TO anon;
GRANT ALL ON FUNCTION public.guard_workspace_member_write() TO authenticated;
GRANT ALL ON FUNCTION public.guard_workspace_member_write() TO service_role;


--
-- Name: FUNCTION handle_new_user(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.handle_new_user() TO authenticated;
GRANT ALL ON FUNCTION public.handle_new_user() TO service_role;


--
-- Name: FUNCTION hook_before_user_created(event jsonb); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.hook_before_user_created(event jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.hook_before_user_created(event jsonb) TO service_role;
GRANT ALL ON FUNCTION public.hook_before_user_created(event jsonb) TO supabase_auth_admin;


--
-- Name: FUNCTION is_app_admin(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.is_app_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_app_admin() TO authenticated;
GRANT ALL ON FUNCTION public.is_app_admin() TO service_role;


--
-- Name: FUNCTION is_self_hosted(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.is_self_hosted() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_self_hosted() TO postgres;
GRANT ALL ON FUNCTION public.is_self_hosted() TO authenticated;
GRANT ALL ON FUNCTION public.is_self_hosted() TO service_role;


--
-- Name: FUNCTION is_workspace_member(w_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.is_workspace_member(w_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_workspace_member(w_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_workspace_member(w_id uuid) TO service_role;


--
-- Name: FUNCTION leave_workspace(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.leave_workspace(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_workspace(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_workspace(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION link_badge_status(p_page_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_badge_status(p_page_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_badge_status(p_page_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.link_badge_status(p_page_id uuid) TO service_role;


--
-- Name: FUNCTION link_block_check(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_block_check() TO anon;
GRANT ALL ON FUNCTION public.link_block_check() TO authenticated;
GRANT ALL ON FUNCTION public.link_block_check() TO service_role;


--
-- Name: FUNCTION link_page_analytics(p_page_id uuid, p_days integer); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_analytics(p_page_id uuid, p_days integer) TO anon;
GRANT ALL ON FUNCTION public.link_page_analytics(p_page_id uuid, p_days integer) TO authenticated;
GRANT ALL ON FUNCTION public.link_page_analytics(p_page_id uuid, p_days integer) TO service_role;


--
-- Name: FUNCTION link_page_check(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_check() TO anon;
GRANT ALL ON FUNCTION public.link_page_check() TO authenticated;
GRANT ALL ON FUNCTION public.link_page_check() TO service_role;


--
-- Name: FUNCTION link_page_doc(p_page_id uuid); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_doc(p_page_id uuid) TO anon;
GRANT ALL ON FUNCTION public.link_page_doc(p_page_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.link_page_doc(p_page_id uuid) TO service_role;


--
-- Name: FUNCTION link_page_first_release(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_first_release() TO anon;
GRANT ALL ON FUNCTION public.link_page_first_release() TO authenticated;
GRANT ALL ON FUNCTION public.link_page_first_release() TO service_role;


--
-- Name: FUNCTION link_page_identities(p_page_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_page_identities(p_page_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_page_identities(p_page_id uuid) TO service_role;


--
-- Name: FUNCTION link_page_load_release(p_page_id uuid, p_version integer); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_load_release(p_page_id uuid, p_version integer) TO anon;
GRANT ALL ON FUNCTION public.link_page_load_release(p_page_id uuid, p_version integer) TO authenticated;
GRANT ALL ON FUNCTION public.link_page_load_release(p_page_id uuid, p_version integer) TO service_role;


--
-- Name: FUNCTION link_page_prune_releases(p_keep integer); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_page_prune_releases(p_keep integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_page_prune_releases(p_keep integer) TO service_role;


--
-- Name: FUNCTION link_page_publish(p_page_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_page_publish(p_page_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_page_publish(p_page_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.link_page_publish(p_page_id uuid) TO service_role;


--
-- Name: FUNCTION link_page_stats(p_page_id uuid, p_days integer); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_page_stats(p_page_id uuid, p_days integer) TO anon;
GRANT ALL ON FUNCTION public.link_page_stats(p_page_id uuid, p_days integer) TO authenticated;
GRANT ALL ON FUNCTION public.link_page_stats(p_page_id uuid, p_days integer) TO service_role;


--
-- Name: FUNCTION link_stats_rollup(p_day date); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_stats_rollup(p_day date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_stats_rollup(p_day date) TO service_role;


--
-- Name: FUNCTION link_template_check(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.link_template_check() TO anon;
GRANT ALL ON FUNCTION public.link_template_check() TO authenticated;
GRANT ALL ON FUNCTION public.link_template_check() TO service_role;


--
-- Name: FUNCTION link_template_moderate(p_id uuid, p_status text, p_featured boolean); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_template_moderate(p_id uuid, p_status text, p_featured boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_template_moderate(p_id uuid, p_status text, p_featured boolean) TO authenticated;
GRANT ALL ON FUNCTION public.link_template_moderate(p_id uuid, p_status text, p_featured boolean) TO service_role;


--
-- Name: FUNCTION link_template_used(p_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_template_used(p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_template_used(p_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.link_template_used(p_id uuid) TO service_role;


--
-- Name: TABLE link_templates; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_templates TO service_role;
GRANT SELECT ON TABLE public.link_templates TO anon;
GRANT SELECT,DELETE ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.workspace_id; Type: ACL; Schema: public
--

GRANT INSERT(workspace_id) ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.created_by; Type: ACL; Schema: public
--

GRANT INSERT(created_by) ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.name; Type: ACL; Schema: public
--

GRANT INSERT(name),UPDATE(name) ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.description; Type: ACL; Schema: public
--

GRANT INSERT(description),UPDATE(description) ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.author_handle; Type: ACL; Schema: public
--

GRANT INSERT(author_handle),UPDATE(author_handle) ON TABLE public.link_templates TO authenticated;


--
-- Name: COLUMN link_templates.doc; Type: ACL; Schema: public
--

GRANT INSERT(doc),UPDATE(doc) ON TABLE public.link_templates TO authenticated;


--
-- Name: FUNCTION link_templates_admin(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.link_templates_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.link_templates_admin() TO authenticated;
GRANT ALL ON FUNCTION public.link_templates_admin() TO service_role;


--
-- Name: FUNCTION mark_target_failed(target_id uuid, err text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.mark_target_failed(target_id uuid, err text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_target_failed(target_id uuid, err text) TO service_role;


--
-- Name: FUNCTION mark_target_progress(target_id uuid, remote_id text, remote_url text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.mark_target_progress(target_id uuid, remote_id text, remote_url text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_target_progress(target_id uuid, remote_id text, remote_url text) TO postgres;
GRANT ALL ON FUNCTION public.mark_target_progress(target_id uuid, remote_id text, remote_url text) TO service_role;


--
-- Name: FUNCTION mark_target_sent(target_id uuid, remote_id text, remote_url text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.mark_target_sent(target_id uuid, remote_id text, remote_url text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_target_sent(target_id uuid, remote_id text, remote_url text) TO service_role;


--
-- Name: FUNCTION notif_admins(p_ws uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.notif_admins(p_ws uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.notif_admins(p_ws uuid) TO service_role;


--
-- Name: FUNCTION notif_insert(p_ws uuid, p_user uuid, p_kind text, p_title text, p_body text, p_href text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.notif_insert(p_ws uuid, p_user uuid, p_kind text, p_title text, p_body text, p_href text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.notif_insert(p_ws uuid, p_user uuid, p_kind text, p_title text, p_body text, p_href text) TO service_role;


--
-- Name: FUNCTION notif_on_accept_invite(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_accept_invite() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_accept_invite() TO service_role;


--
-- Name: FUNCTION notif_on_approval_decided(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_approval_decided() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_approval_decided() TO service_role;


--
-- Name: FUNCTION notif_on_approval_open(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_approval_open() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_approval_open() TO service_role;


--
-- Name: FUNCTION notif_on_member_removed(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_member_removed() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_member_removed() TO service_role;


--
-- Name: FUNCTION notif_on_role_change(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_role_change() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_role_change() TO service_role;


--
-- Name: FUNCTION notif_on_target_status(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notif_on_target_status() TO authenticated;
GRANT ALL ON FUNCTION public.notif_on_target_status() TO service_role;


--
-- Name: FUNCTION notif_provider_label(p text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.notif_provider_label(p text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.notif_provider_label(p text) TO authenticated;
GRANT ALL ON FUNCTION public.notif_provider_label(p text) TO service_role;


--
-- Name: FUNCTION notif_queue_push(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.notif_queue_push() FROM PUBLIC;
GRANT ALL ON FUNCTION public.notif_queue_push() TO service_role;


--
-- Name: FUNCTION notify_channel_expired(p_workspace_id uuid, p_channel_id uuid, p_provider text, p_reason text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.notify_channel_expired(p_workspace_id uuid, p_channel_id uuid, p_provider text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.notify_channel_expired(p_workspace_id uuid, p_channel_id uuid, p_provider text, p_reason text) TO service_role;


--
-- Name: FUNCTION notify_on_platform_comment(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.notify_on_platform_comment() TO postgres;
GRANT ALL ON FUNCTION public.notify_on_platform_comment() TO anon;
GRANT ALL ON FUNCTION public.notify_on_platform_comment() TO authenticated;
GRANT ALL ON FUNCTION public.notify_on_platform_comment() TO service_role;


--
-- Name: FUNCTION owner_plan(p_owner_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.owner_plan(p_owner_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.owner_plan(p_owner_id uuid) TO postgres;
GRANT ALL ON FUNCTION public.owner_plan(p_owner_id uuid) TO service_role;


--
-- Name: FUNCTION posting_insights(p_workspace uuid, p_tz text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.posting_insights(p_workspace uuid, p_tz text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.posting_insights(p_workspace uuid, p_tz text) TO authenticated;
GRANT ALL ON FUNCTION public.posting_insights(p_workspace uuid, p_tz text) TO service_role;


--
-- Name: FUNCTION premium_handle_attach(p_handle text, p_workspace uuid, p_session text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_attach(p_handle text, p_workspace uuid, p_session text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_attach(p_handle text, p_workspace uuid, p_session text) TO service_role;


--
-- Name: FUNCTION premium_handle_complete(p_session text, p_handle text, p_workspace uuid, p_page uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_complete(p_session text, p_handle text, p_workspace uuid, p_page uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_complete(p_session text, p_handle text, p_workspace uuid, p_page uuid) TO service_role;


--
-- Name: FUNCTION premium_handle_hold(p_handle text, p_workspace uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_hold(p_handle text, p_workspace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_hold(p_handle text, p_workspace uuid) TO service_role;


--
-- Name: FUNCTION premium_handle_info(p_handle text, p_workspace uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_info(p_handle text, p_workspace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_info(p_handle text, p_workspace uuid) TO authenticated;
GRANT ALL ON FUNCTION public.premium_handle_info(p_handle text, p_workspace uuid) TO service_role;


--
-- Name: FUNCTION premium_handle_release(p_session text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_release(p_session text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_release(p_session text) TO service_role;


--
-- Name: FUNCTION premium_handle_set(p_handle text, p_price_cents integer, p_currency text, p_note text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_set(p_handle text, p_price_cents integer, p_currency text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_set(p_handle text, p_price_cents integer, p_currency text, p_note text) TO authenticated;
GRANT ALL ON FUNCTION public.premium_handle_set(p_handle text, p_price_cents integer, p_currency text, p_note text) TO service_role;


--
-- Name: FUNCTION premium_handle_withdraw(p_handle text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handle_withdraw(p_handle text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handle_withdraw(p_handle text) TO authenticated;
GRANT ALL ON FUNCTION public.premium_handle_withdraw(p_handle text) TO service_role;


--
-- Name: TABLE premium_handles; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.premium_handles TO service_role;


--
-- Name: COLUMN premium_handles.handle; Type: ACL; Schema: public
--

GRANT SELECT(handle) ON TABLE public.premium_handles TO anon;
GRANT SELECT(handle) ON TABLE public.premium_handles TO authenticated;


--
-- Name: COLUMN premium_handles.price_cents; Type: ACL; Schema: public
--

GRANT SELECT(price_cents) ON TABLE public.premium_handles TO anon;
GRANT SELECT(price_cents) ON TABLE public.premium_handles TO authenticated;


--
-- Name: COLUMN premium_handles.currency; Type: ACL; Schema: public
--

GRANT SELECT(currency) ON TABLE public.premium_handles TO anon;
GRANT SELECT(currency) ON TABLE public.premium_handles TO authenticated;


--
-- Name: COLUMN premium_handles.status; Type: ACL; Schema: public
--

GRANT SELECT(status) ON TABLE public.premium_handles TO anon;
GRANT SELECT(status) ON TABLE public.premium_handles TO authenticated;


--
-- Name: FUNCTION premium_handles_admin(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.premium_handles_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.premium_handles_admin() TO authenticated;
GRANT ALL ON FUNCTION public.premium_handles_admin() TO service_role;


--
-- Name: FUNCTION provider_daily_limit(p_provider public.provider_key); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.provider_daily_limit(p_provider public.provider_key) FROM PUBLIC;
GRANT ALL ON FUNCTION public.provider_daily_limit(p_provider public.provider_key) TO authenticated;
GRANT ALL ON FUNCTION public.provider_daily_limit(p_provider public.provider_key) TO service_role;


--
-- Name: FUNCTION prune_job_history(p_job_days integer, p_cron_days integer); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.prune_job_history(p_job_days integer, p_cron_days integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.prune_job_history(p_job_days integer, p_cron_days integer) TO postgres;
GRANT ALL ON FUNCTION public.prune_job_history(p_job_days integer, p_cron_days integer) TO service_role;


--
-- Name: FUNCTION purge_channel_data(p_channel uuid, p_workspace uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.purge_channel_data(p_channel uuid, p_workspace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_channel_data(p_channel uuid, p_workspace uuid) TO postgres;
GRANT ALL ON FUNCTION public.purge_channel_data(p_channel uuid, p_workspace uuid) TO service_role;


--
-- Name: FUNCTION purge_dead_channel_inbox(p_grace interval); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.purge_dead_channel_inbox(p_grace interval) FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_dead_channel_inbox(p_grace interval) TO service_role;


--
-- Name: FUNCTION purge_expired_media(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.purge_expired_media() FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_expired_media() TO service_role;


--
-- Name: FUNCTION purge_unconfirmed_signups(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.purge_unconfirmed_signups() FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_unconfirmed_signups() TO service_role;


--
-- Name: FUNCTION reclaim_stale_jobs(p_older_than interval); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.reclaim_stale_jobs(p_older_than interval) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reclaim_stale_jobs(p_older_than interval) TO postgres;
GRANT ALL ON FUNCTION public.reclaim_stale_jobs(p_older_than interval) TO service_role;


--
-- Name: FUNCTION release_token_refresh(p_channel_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.release_token_refresh(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.release_token_refresh(p_channel_id uuid) TO service_role;


--
-- Name: FUNCTION remove_member(p_workspace_id uuid, p_user_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.remove_member(p_workspace_id uuid, p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_member(p_workspace_id uuid, p_user_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.remove_member(p_workspace_id uuid, p_user_id uuid) TO service_role;


--
-- Name: FUNCTION report_message_after_insert(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.report_message_after_insert() FROM PUBLIC;
GRANT ALL ON FUNCTION public.report_message_after_insert() TO service_role;


--
-- Name: FUNCTION report_message_before_insert(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.report_message_before_insert() FROM PUBLIC;
GRANT ALL ON FUNCTION public.report_message_before_insert() TO service_role;


--
-- Name: FUNCTION request_analytics_refresh(p_workspace uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.request_analytics_refresh(p_workspace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.request_analytics_refresh(p_workspace uuid) TO authenticated;
GRANT ALL ON FUNCTION public.request_analytics_refresh(p_workspace uuid) TO service_role;


--
-- Name: FUNCTION rollup_post_status(p_post_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.rollup_post_status(p_post_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.rollup_post_status(p_post_id uuid) TO service_role;


--
-- Name: FUNCTION set_member_billing(p_member_id uuid, p_allowed boolean); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.set_member_billing(p_member_id uuid, p_allowed boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_member_billing(p_member_id uuid, p_allowed boolean) TO authenticated;
GRANT ALL ON FUNCTION public.set_member_billing(p_member_id uuid, p_allowed boolean) TO service_role;


--
-- Name: FUNCTION set_member_grants(p_member_id uuid, p_providers public.provider_key[], p_all_channels boolean); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.set_member_grants(p_member_id uuid, p_providers public.provider_key[], p_all_channels boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_member_grants(p_member_id uuid, p_providers public.provider_key[], p_all_channels boolean) TO authenticated;
GRANT ALL ON FUNCTION public.set_member_grants(p_member_id uuid, p_providers public.provider_key[], p_all_channels boolean) TO service_role;


--
-- Name: FUNCTION set_member_role(p_member_id uuid, p_role public.team_role); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.set_member_role(p_member_id uuid, p_role public.team_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_member_role(p_member_id uuid, p_role public.team_role) TO authenticated;
GRANT ALL ON FUNCTION public.set_member_role(p_member_id uuid, p_role public.team_role) TO service_role;


--
-- Name: FUNCTION set_my_country(p_country text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.set_my_country(p_country text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_my_country(p_country text) TO anon;
GRANT ALL ON FUNCTION public.set_my_country(p_country text) TO authenticated;
GRANT ALL ON FUNCTION public.set_my_country(p_country text) TO service_role;


--
-- Name: FUNCTION set_signup_country_from_meta(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.set_signup_country_from_meta() TO anon;
GRANT ALL ON FUNCTION public.set_signup_country_from_meta() TO authenticated;
GRANT ALL ON FUNCTION public.set_signup_country_from_meta() TO service_role;


--
-- Name: FUNCTION signup_gmail_key(e text); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.signup_gmail_key(e text) TO anon;
GRANT ALL ON FUNCTION public.signup_gmail_key(e text) TO authenticated;
GRANT ALL ON FUNCTION public.signup_gmail_key(e text) TO service_role;


--
-- Name: FUNCTION signup_is_big_provider(d text); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.signup_is_big_provider(d text) TO anon;
GRANT ALL ON FUNCTION public.signup_is_big_provider(d text) TO authenticated;
GRANT ALL ON FUNCTION public.signup_is_big_provider(d text) TO service_role;


--
-- Name: FUNCTION snapshot_post_media_on_delete(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.snapshot_post_media_on_delete() TO authenticated;
GRANT ALL ON FUNCTION public.snapshot_post_media_on_delete() TO service_role;


--
-- Name: FUNCTION storage_workspace_id(obj_name text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.storage_workspace_id(obj_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.storage_workspace_id(obj_name text) TO authenticated;
GRANT ALL ON FUNCTION public.storage_workspace_id(obj_name text) TO service_role;


--
-- Name: FUNCTION sweep_publish_state(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.sweep_publish_state() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sweep_publish_state() TO postgres;
GRANT ALL ON FUNCTION public.sweep_publish_state() TO service_role;


--
-- Name: FUNCTION sync_ai_reply_draft_status(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.sync_ai_reply_draft_status() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_ai_reply_draft_status() TO service_role;


--
-- Name: FUNCTION sync_auto_reply_event_status(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.sync_auto_reply_event_status() TO anon;
GRANT ALL ON FUNCTION public.sync_auto_reply_event_status() TO authenticated;
GRANT ALL ON FUNCTION public.sync_auto_reply_event_status() TO service_role;


--
-- Name: FUNCTION sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean) TO postgres;
GRANT ALL ON FUNCTION public.sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean) TO anon;
GRANT ALL ON FUNCTION public.sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean) TO authenticated;
GRANT ALL ON FUNCTION public.sync_interval_minutes(p_provider text, p_kind text, p_webhook boolean) TO service_role;


--
-- Name: FUNCTION sync_publish_job(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.sync_publish_job() FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_publish_job() TO postgres;
GRANT ALL ON FUNCTION public.sync_publish_job() TO service_role;


--
-- Name: FUNCTION touch_updated_at(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.touch_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.touch_updated_at() TO service_role;


--
-- Name: FUNCTION track_channel_dead_since(); Type: ACL; Schema: public
--

GRANT ALL ON FUNCTION public.track_channel_dead_since() TO anon;
GRANT ALL ON FUNCTION public.track_channel_dead_since() TO authenticated;
GRANT ALL ON FUNCTION public.track_channel_dead_since() TO service_role;


--
-- Name: FUNCTION vault_create_secret(secret text, secret_name text, secret_description text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.vault_create_secret(secret text, secret_name text, secret_description text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.vault_create_secret(secret text, secret_name text, secret_description text) TO service_role;


--
-- Name: FUNCTION vault_delete_secret(secret_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.vault_delete_secret(secret_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.vault_delete_secret(secret_id uuid) TO service_role;


--
-- Name: FUNCTION vault_delete_secret_by_name(secret_name text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.vault_delete_secret_by_name(secret_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.vault_delete_secret_by_name(secret_name text) TO service_role;


--
-- Name: FUNCTION vault_read_secret(secret_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.vault_read_secret(secret_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.vault_read_secret(secret_id uuid) TO service_role;


--
-- Name: FUNCTION vault_update_secret(secret_id uuid, secret text); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.vault_update_secret(secret_id uuid, secret text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.vault_update_secret(secret_id uuid, secret text) TO service_role;


--
-- Name: FUNCTION workspace_ai_providers_drop_secret(); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_ai_providers_drop_secret() FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_ai_providers_drop_secret() TO service_role;


--
-- Name: FUNCTION workspace_entitlement(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_entitlement(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_entitlement(p_workspace_id uuid) TO postgres;
GRANT ALL ON FUNCTION public.workspace_entitlement(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.workspace_entitlement(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION workspace_plan(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_plan(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_plan(p_workspace_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.workspace_plan(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION workspace_role(w_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_role(w_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_role(w_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.workspace_role(w_id uuid) TO service_role;


--
-- Name: FUNCTION workspace_storage_limit(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_storage_limit(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_storage_limit(p_workspace_id uuid) TO service_role;


--
-- Name: FUNCTION workspace_storage_used(p_workspace_id uuid); Type: ACL; Schema: public
--

REVOKE ALL ON FUNCTION public.workspace_storage_used(p_workspace_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.workspace_storage_used(p_workspace_id uuid) TO service_role;


--
-- Name: TABLE reports; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.reports TO anon;
GRANT ALL ON TABLE public.reports TO authenticated;
GRANT ALL ON TABLE public.reports TO service_role;


--
-- Name: TABLE profiles; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;


--
-- Name: TABLE subscriptions; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.subscriptions TO anon;
GRANT ALL ON TABLE public.subscriptions TO authenticated;
GRANT ALL ON TABLE public.subscriptions TO service_role;


--
-- Name: TABLE workspaces; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.workspaces TO anon;
GRANT ALL ON TABLE public.workspaces TO authenticated;
GRANT ALL ON TABLE public.workspaces TO service_role;


--
-- Name: TABLE report_messages; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.report_messages TO anon;
GRANT ALL ON TABLE public.report_messages TO authenticated;
GRANT ALL ON TABLE public.report_messages TO service_role;


--
-- Name: TABLE ai_reply_drafts; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.ai_reply_drafts TO anon;
GRANT ALL ON TABLE public.ai_reply_drafts TO authenticated;
GRANT ALL ON TABLE public.ai_reply_drafts TO service_role;


--
-- Name: TABLE ai_reply_settings; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.ai_reply_settings TO anon;
GRANT ALL ON TABLE public.ai_reply_settings TO authenticated;
GRANT ALL ON TABLE public.ai_reply_settings TO service_role;


--
-- Name: TABLE ai_usage_events; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.ai_usage_events TO anon;
GRANT ALL ON TABLE public.ai_usage_events TO authenticated;
GRANT ALL ON TABLE public.ai_usage_events TO service_role;


--
-- Name: TABLE announcement_reads; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.announcement_reads TO postgres;
GRANT ALL ON TABLE public.announcement_reads TO anon;
GRANT ALL ON TABLE public.announcement_reads TO authenticated;
GRANT ALL ON TABLE public.announcement_reads TO service_role;


--
-- Name: TABLE announcements; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.announcements TO postgres;
GRANT ALL ON TABLE public.announcements TO anon;
GRANT ALL ON TABLE public.announcements TO authenticated;
GRANT ALL ON TABLE public.announcements TO service_role;


--
-- Name: TABLE app_admins; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.app_admins TO anon;
GRANT ALL ON TABLE public.app_admins TO authenticated;
GRANT ALL ON TABLE public.app_admins TO service_role;


--
-- Name: TABLE approvals; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.approvals TO anon;
GRANT ALL ON TABLE public.approvals TO authenticated;
GRANT ALL ON TABLE public.approvals TO service_role;


--
-- Name: TABLE auto_reply_events; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.auto_reply_events TO anon;
GRANT ALL ON TABLE public.auto_reply_events TO authenticated;
GRANT ALL ON TABLE public.auto_reply_events TO service_role;


--
-- Name: TABLE auto_reply_rules; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.auto_reply_rules TO anon;
GRANT ALL ON TABLE public.auto_reply_rules TO authenticated;
GRANT ALL ON TABLE public.auto_reply_rules TO service_role;


--
-- Name: TABLE auto_reply_settings; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.auto_reply_settings TO anon;
GRANT ALL ON TABLE public.auto_reply_settings TO authenticated;
GRANT ALL ON TABLE public.auto_reply_settings TO service_role;


--
-- Name: TABLE billing_events; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.billing_events TO anon;
GRANT ALL ON TABLE public.billing_events TO authenticated;
GRANT ALL ON TABLE public.billing_events TO service_role;


--
-- Name: TABLE channel_alerts_sent; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_alerts_sent TO service_role;


--
-- Name: TABLE channel_identities; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_identities TO service_role;


--
-- Name: TABLE channel_messages; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_messages TO anon;
GRANT ALL ON TABLE public.channel_messages TO authenticated;
GRANT ALL ON TABLE public.channel_messages TO service_role;


--
-- Name: TABLE channel_posts; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_posts TO anon;
GRANT ALL ON TABLE public.channel_posts TO authenticated;
GRANT ALL ON TABLE public.channel_posts TO service_role;


--
-- Name: TABLE channel_stats; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_stats TO anon;
GRANT ALL ON TABLE public.channel_stats TO authenticated;
GRANT ALL ON TABLE public.channel_stats TO service_role;


--
-- Name: TABLE channel_stats_history; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_stats_history TO postgres;
GRANT ALL ON TABLE public.channel_stats_history TO anon;
GRANT ALL ON TABLE public.channel_stats_history TO authenticated;
GRANT ALL ON TABLE public.channel_stats_history TO service_role;


--
-- Name: TABLE channel_tokens; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.channel_tokens TO anon;
GRANT ALL ON TABLE public.channel_tokens TO authenticated;
GRANT ALL ON TABLE public.channel_tokens TO service_role;


--
-- Name: TABLE comment_posts; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.comment_posts TO postgres;
GRANT ALL ON TABLE public.comment_posts TO anon;
GRANT ALL ON TABLE public.comment_posts TO authenticated;
GRANT ALL ON TABLE public.comment_posts TO service_role;


--
-- Name: TABLE comments; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.comments TO postgres;
GRANT ALL ON TABLE public.comments TO anon;
GRANT ALL ON TABLE public.comments TO authenticated;
GRANT ALL ON TABLE public.comments TO service_role;


--
-- Name: TABLE community_reads; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.community_reads TO postgres;
GRANT ALL ON TABLE public.community_reads TO anon;
GRANT ALL ON TABLE public.community_reads TO authenticated;
GRANT ALL ON TABLE public.community_reads TO service_role;


--
-- Name: TABLE connected_channels; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.connected_channels TO anon;
GRANT ALL ON TABLE public.connected_channels TO authenticated;
GRANT ALL ON TABLE public.connected_channels TO service_role;


--
-- Name: TABLE content_bank_folders; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.content_bank_folders TO anon;
GRANT ALL ON TABLE public.content_bank_folders TO authenticated;
GRANT ALL ON TABLE public.content_bank_folders TO service_role;


--
-- Name: TABLE content_bank_items; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.content_bank_items TO anon;
GRANT ALL ON TABLE public.content_bank_items TO authenticated;
GRANT ALL ON TABLE public.content_bank_items TO service_role;


--
-- Name: TABLE content_banks; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.content_banks TO anon;
GRANT ALL ON TABLE public.content_banks TO authenticated;
GRANT ALL ON TABLE public.content_banks TO service_role;


--
-- Name: TABLE conversations; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.conversations TO postgres;
GRANT ALL ON TABLE public.conversations TO anon;
GRANT ALL ON TABLE public.conversations TO authenticated;
GRANT ALL ON TABLE public.conversations TO service_role;


--
-- Name: TABLE design_renders; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.design_renders TO service_role;


--
-- Name: TABLE draft_media; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.draft_media TO postgres;
GRANT ALL ON TABLE public.draft_media TO service_role;


--
-- Name: SEQUENCE job_queue_id_seq; Type: ACL; Schema: public
--

GRANT ALL ON SEQUENCE public.job_queue_id_seq TO anon;
GRANT ALL ON SEQUENCE public.job_queue_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.job_queue_id_seq TO service_role;


--
-- Name: TABLE library_items; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.library_items TO anon;
GRANT ALL ON TABLE public.library_items TO authenticated;
GRANT ALL ON TABLE public.library_items TO service_role;


--
-- Name: TABLE link_blocks; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_blocks TO anon;
GRANT ALL ON TABLE public.link_blocks TO authenticated;
GRANT ALL ON TABLE public.link_blocks TO service_role;


--
-- Name: TABLE link_events; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_events TO anon;
GRANT ALL ON TABLE public.link_events TO authenticated;
GRANT ALL ON TABLE public.link_events TO service_role;


--
-- Name: SEQUENCE link_events_id_seq; Type: ACL; Schema: public
--

GRANT ALL ON SEQUENCE public.link_events_id_seq TO anon;
GRANT ALL ON SEQUENCE public.link_events_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.link_events_id_seq TO service_role;


--
-- Name: TABLE link_files; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_files TO service_role;
GRANT SELECT ON TABLE public.link_files TO authenticated;


--
-- Name: TABLE link_orders; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_orders TO service_role;
GRANT SELECT ON TABLE public.link_orders TO authenticated;


--
-- Name: TABLE link_page_releases; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_page_releases TO anon;
GRANT ALL ON TABLE public.link_page_releases TO authenticated;
GRANT ALL ON TABLE public.link_page_releases TO service_role;


--
-- Name: TABLE link_pages; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_pages TO anon;
GRANT ALL ON TABLE public.link_pages TO authenticated;
GRANT ALL ON TABLE public.link_pages TO service_role;


--
-- Name: TABLE link_stats_daily; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_stats_daily TO service_role;
GRANT SELECT ON TABLE public.link_stats_daily TO authenticated;


--
-- Name: TABLE link_stats_dims; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.link_stats_dims TO service_role;
GRANT SELECT ON TABLE public.link_stats_dims TO authenticated;


--
-- Name: TABLE mcp_confirmations; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.mcp_confirmations TO anon;
GRANT ALL ON TABLE public.mcp_confirmations TO authenticated;
GRANT ALL ON TABLE public.mcp_confirmations TO service_role;


--
-- Name: TABLE mcp_logs; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.mcp_logs TO anon;
GRANT ALL ON TABLE public.mcp_logs TO authenticated;
GRANT ALL ON TABLE public.mcp_logs TO service_role;


--
-- Name: SEQUENCE mcp_logs_id_seq; Type: ACL; Schema: public
--

GRANT ALL ON SEQUENCE public.mcp_logs_id_seq TO anon;
GRANT ALL ON SEQUENCE public.mcp_logs_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.mcp_logs_id_seq TO service_role;


--
-- Name: TABLE media_assets; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.media_assets TO anon;
GRANT ALL ON TABLE public.media_assets TO authenticated;
GRANT ALL ON TABLE public.media_assets TO service_role;


--
-- Name: TABLE media_integrations; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.media_integrations TO anon;
GRANT ALL ON TABLE public.media_integrations TO authenticated;
GRANT ALL ON TABLE public.media_integrations TO service_role;


--
-- Name: TABLE media_uploads; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.media_uploads TO anon;
GRANT ALL ON TABLE public.media_uploads TO authenticated;
GRANT ALL ON TABLE public.media_uploads TO service_role;


--
-- Name: TABLE member_account_grants; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.member_account_grants TO anon;
GRANT ALL ON TABLE public.member_account_grants TO authenticated;
GRANT ALL ON TABLE public.member_account_grants TO service_role;


--
-- Name: TABLE member_channel_grants; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.member_channel_grants TO anon;
GRANT ALL ON TABLE public.member_channel_grants TO authenticated;
GRANT ALL ON TABLE public.member_channel_grants TO service_role;


--
-- Name: TABLE messages; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.messages TO postgres;
GRANT ALL ON TABLE public.messages TO anon;
GRANT ALL ON TABLE public.messages TO authenticated;
GRANT ALL ON TABLE public.messages TO service_role;


--
-- Name: TABLE notifications; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.notifications TO anon;
GRANT ALL ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;


--
-- Name: TABLE notion_connections; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.notion_connections TO anon;
GRANT ALL ON TABLE public.notion_connections TO authenticated;
GRANT ALL ON TABLE public.notion_connections TO service_role;


--
-- Name: TABLE notion_imports; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.notion_imports TO anon;
GRANT ALL ON TABLE public.notion_imports TO authenticated;
GRANT ALL ON TABLE public.notion_imports TO service_role;


--
-- Name: TABLE oauth_clients; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.oauth_clients TO anon;
GRANT ALL ON TABLE public.oauth_clients TO authenticated;
GRANT ALL ON TABLE public.oauth_clients TO service_role;


--
-- Name: TABLE oauth_codes; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.oauth_codes TO anon;
GRANT ALL ON TABLE public.oauth_codes TO authenticated;
GRANT ALL ON TABLE public.oauth_codes TO service_role;


--
-- Name: TABLE oauth_grants; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.oauth_grants TO anon;
GRANT ALL ON TABLE public.oauth_grants TO authenticated;
GRANT ALL ON TABLE public.oauth_grants TO service_role;


--
-- Name: TABLE oauth_states; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.oauth_states TO anon;
GRANT ALL ON TABLE public.oauth_states TO authenticated;
GRANT ALL ON TABLE public.oauth_states TO service_role;


--
-- Name: TABLE plan_limits; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.plan_limits TO anon;
GRANT ALL ON TABLE public.plan_limits TO authenticated;
GRANT ALL ON TABLE public.plan_limits TO service_role;


--
-- Name: TABLE platform_comments; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.platform_comments TO postgres;
GRANT ALL ON TABLE public.platform_comments TO anon;
GRANT ALL ON TABLE public.platform_comments TO authenticated;
GRANT ALL ON TABLE public.platform_comments TO service_role;


--
-- Name: TABLE post_media; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.post_media TO anon;
GRANT ALL ON TABLE public.post_media TO authenticated;
GRANT ALL ON TABLE public.post_media TO service_role;


--
-- Name: TABLE post_sources; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.post_sources TO anon;
GRANT ALL ON TABLE public.post_sources TO authenticated;
GRANT ALL ON TABLE public.post_sources TO service_role;


--
-- Name: TABLE post_stats; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.post_stats TO anon;
GRANT ALL ON TABLE public.post_stats TO authenticated;
GRANT ALL ON TABLE public.post_stats TO service_role;


--
-- Name: TABLE post_targets; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.post_targets TO anon;
GRANT ALL ON TABLE public.post_targets TO authenticated;
GRANT ALL ON TABLE public.post_targets TO service_role;


--
-- Name: TABLE posts; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.posts TO anon;
GRANT ALL ON TABLE public.posts TO authenticated;
GRANT ALL ON TABLE public.posts TO service_role;


--
-- Name: TABLE provider_daily_limits; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.provider_daily_limits TO service_role;


--
-- Name: TABLE push_tokens; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.push_tokens TO anon;
GRANT ALL ON TABLE public.push_tokens TO authenticated;
GRANT ALL ON TABLE public.push_tokens TO service_role;


--
-- Name: TABLE seller_accounts; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.seller_accounts TO service_role;
GRANT SELECT ON TABLE public.seller_accounts TO authenticated;


--
-- Name: TABLE sheets_connections; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.sheets_connections TO anon;
GRANT ALL ON TABLE public.sheets_connections TO authenticated;
GRANT ALL ON TABLE public.sheets_connections TO service_role;


--
-- Name: TABLE sheets_imports; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.sheets_imports TO anon;
GRANT ALL ON TABLE public.sheets_imports TO authenticated;
GRANT ALL ON TABLE public.sheets_imports TO service_role;


--
-- Name: TABLE signup_blocked_domains; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.signup_blocked_domains TO service_role;
GRANT SELECT ON TABLE public.signup_blocked_domains TO supabase_auth_admin;


--
-- Name: TABLE signup_rejections; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.signup_rejections TO service_role;
GRANT INSERT ON TABLE public.signup_rejections TO supabase_auth_admin;


--
-- Name: SEQUENCE signup_rejections_id_seq; Type: ACL; Schema: public
--

GRANT ALL ON SEQUENCE public.signup_rejections_id_seq TO anon;
GRANT ALL ON SEQUENCE public.signup_rejections_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.signup_rejections_id_seq TO service_role;
GRANT USAGE ON SEQUENCE public.signup_rejections_id_seq TO supabase_auth_admin;


--
-- Name: TABLE usage_counters; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.usage_counters TO anon;
GRANT ALL ON TABLE public.usage_counters TO authenticated;
GRANT ALL ON TABLE public.usage_counters TO service_role;


--
-- Name: TABLE web_popup_seen; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.web_popup_seen TO anon;
GRANT ALL ON TABLE public.web_popup_seen TO authenticated;
GRANT ALL ON TABLE public.web_popup_seen TO service_role;


--
-- Name: TABLE web_popups; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.web_popups TO anon;
GRANT ALL ON TABLE public.web_popups TO authenticated;
GRANT ALL ON TABLE public.web_popups TO service_role;


--
-- Name: TABLE workspace_ai_providers; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.workspace_ai_providers TO service_role;


--
-- Name: TABLE workspace_api_keys; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.workspace_api_keys TO anon;
GRANT ALL ON TABLE public.workspace_api_keys TO authenticated;
GRANT ALL ON TABLE public.workspace_api_keys TO service_role;


--
-- Name: TABLE workspace_members; Type: ACL; Schema: public
--

GRANT ALL ON TABLE public.workspace_members TO anon;
GRANT ALL ON TABLE public.workspace_members TO authenticated;
GRANT ALL ON TABLE public.workspace_members TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- PostgreSQL database dump complete
--



-- Reference data: plan limits, per-network daily caps, throwaway email domains.
INSERT INTO public.plan_limits (plan, channels, scheduled_posts_per_channel, ai_credits, users, workspaces, watermark_required, storage_bytes, banks, bank_items, link_pages) VALUES ('free', 3, 10, 20, 1, 1, true, 2147483648, 1, 10, 1) ON CONFLICT DO NOTHING;
INSERT INTO public.plan_limits (plan, channels, scheduled_posts_per_channel, ai_credits, users, workspaces, watermark_required, storage_bytes, banks, bank_items, link_pages) VALUES ('solo', 6, NULL, 500, 1, 1, false, 26843545600, 3, 100, 1) ON CONFLICT DO NOTHING;
INSERT INTO public.plan_limits (plan, channels, scheduled_posts_per_channel, ai_credits, users, workspaces, watermark_required, storage_bytes, banks, bank_items, link_pages) VALUES ('team', 25, NULL, 1500, 5, 3, false, 107374182400, 10, 1000, 3) ON CONFLICT DO NOTHING;
INSERT INTO public.plan_limits (plan, channels, scheduled_posts_per_channel, ai_credits, users, workspaces, watermark_required, storage_bytes, banks, bank_items, link_pages) VALUES ('business', 100, NULL, 5000, NULL, 6, false, 536870912000, NULL, NULL, 10) ON CONFLICT DO NOTHING;
INSERT INTO public.plan_limits (plan, channels, scheduled_posts_per_channel, ai_credits, users, workspaces, watermark_required, storage_bytes, banks, bank_items, link_pages) VALUES ('ultimate', NULL, NULL, 10000, NULL, NULL, false, NULL, NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('facebook', 35) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('instagram', 50) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('x', 50) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('linkedin', 50) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('pinterest', 5) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('tiktok', 25) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('gmb', 50) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('youtube', 10) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('mastodon', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('threads', 250) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('bluesky', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('telegram', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('discord', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('wordpress', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('devto', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('hashnode', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('ghost', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.provider_daily_limits (provider, max_per_24h) VALUES ('vk', 100) ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('10minutemail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('10minutemail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('20minutemail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('33mail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('anonaddy.me') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('burnermail.io') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('byom.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('claimab.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('cock.li') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('cs.email') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('deadaddress.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('discard.email') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('discardmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('dispostable.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('dropmail.me') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('emailondeck.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('emailfake.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('emailtemporanea.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fakeinbox.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fakemail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fexpost.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fexbox.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('getairmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('getnada.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.biz') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.info') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamail.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('guerrillamailblock.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('grr.la') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('harakirimail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('inboxbear.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('inboxkitten.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('instaddr.ch') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('jetable.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('kurzepost.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('luxusmail.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mail.tm') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mail-temp.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailcatch.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('maildrop.cc') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailinator.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailinator.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailinator2.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailnesia.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailpoof.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailsac.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailtemp.info') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mintemail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('moakt.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mohmal.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mvrht.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mytemp.email') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('nada.email') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('nwytg.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('owlymail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('pokemail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('rootfest.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('sharklasers.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spam4.me') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spamgourmet.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spambox.us') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spamdecoy.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tafmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('temp-mail.io') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('temp-mail.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempemail.co') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempinbox.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempmail.dev') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempmail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempmail.plus') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempmailo.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tempr.email') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('throwawaymail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tmail.ws') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tmailor.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tmpmail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tmpmail.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('trashmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('trashmail.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('trashmail.io') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('trashmail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('vomoto.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('wegwerfmail.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('yopmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('yopmail.fr') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('yopmail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('zeroe.ml') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailto.plus') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fviainboxes.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('emltmp.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('tmpbox.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailbox.in.ua') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('1secmail.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('1secmail.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('1secmail.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('esiix.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('wwjmp.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('xojxe.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('yoggm.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('kzccv.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('qiott.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('vjuum.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('laafd.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('txcct.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('rteet.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('dpptd.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('icznn.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('lyricspad.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('somelora.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('smykwb.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('bheps.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('imgof.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('cyclelove.cc') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('linshiyouxiang.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('chacuo.net') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('027168.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('bccto.me') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('xkx.me') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('mailnull.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spamex.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('spamfree24.org') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('trbvm.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('armyspy.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('cuvox.de') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('dayrep.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('einrot.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('fleckens.hu') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('gustr.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('jourrapide.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('rhyta.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('superrito.com') ON CONFLICT DO NOTHING;
INSERT INTO public.signup_blocked_domains (domain) VALUES ('teleworm.us') ON CONFLICT DO NOTHING;

-- Storage buckets.
insert into storage.buckets (id, name, public, file_size_limit) values ('post-media', 'post-media', false, NULL) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit) values ('blog-media', 'blog-media', true, NULL) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit) values ('report-media', 'report-media', false, NULL) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit) values ('avatars', 'avatars', false, 5242880) on conflict (id) do nothing;
-- The media store when it is Supabase Storage itself (S3_ENDPOINT=<SUPABASE_URL>/storage/v1/s3):
-- post media, thumbnails and files sold on link pages. Private: only the S3
-- access keys reach it.
insert into storage.buckets (id, name, public, file_size_limit) values ('sosial-media', 'sosial-media', false, NULL) on conflict (id) do nothing;

-- Storage access rules.
create policy avatars_owner_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy avatars_team_member_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = 'teams'::text) AND public.is_workspace_member(((storage.foldername(name))[2])::uuid)));
create policy avatars_teammate_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] <> 'teams'::text) AND (EXISTS ( SELECT 1
   FROM (public.workspace_members m1
     JOIN public.workspace_members m2 ON ((m1.workspace_id = m2.workspace_id)))
  WHERE ((m1.user_id = auth.uid()) AND (m1.status = 'active'::public.member_status) AND (m2.user_id = ((storage.foldername(objects.name))[1])::uuid) AND (m2.status = 'active'::public.member_status))))));
create policy blog_media_admin_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'blog-media'::text) AND public.is_app_admin()));
create policy blog_media_admin_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'blog-media'::text) AND public.is_app_admin()));
create policy blog_media_admin_update on storage.objects as PERMISSIVE for UPDATE to authenticated using (((bucket_id = 'blog-media'::text) AND public.is_app_admin())) with check (((bucket_id = 'blog-media'::text) AND public.is_app_admin()));
create policy blog_media_public_read on storage.objects as PERMISSIVE for SELECT to anon, authenticated using ((bucket_id = 'blog-media'::text));
create policy media_obj_member_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'post-media'::text) AND public.is_workspace_member(public.storage_workspace_id(name))));
create policy media_obj_member_read on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'post-media'::text) AND public.is_workspace_member(public.storage_workspace_id(name))));
create policy media_obj_uploader_admin_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'post-media'::text) AND ((public.workspace_role(public.storage_workspace_id(name)) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (owner = auth.uid()))));
create policy media_obj_uploader_admin_write on storage.objects as PERMISSIVE for UPDATE to authenticated using (((bucket_id = 'post-media'::text) AND ((public.workspace_role(public.storage_workspace_id(name)) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (owner = auth.uid())))) with check (((bucket_id = 'post-media'::text) AND ((public.workspace_role(public.storage_workspace_id(name)) = ANY (ARRAY['owner'::public.team_role, 'admin'::public.team_role])) OR (owner = auth.uid()))));
create policy report_media_owner_delete on storage.objects as PERMISSIVE for DELETE to authenticated using (((bucket_id = 'report-media'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy report_media_owner_insert on storage.objects as PERMISSIVE for INSERT to authenticated with check (((bucket_id = 'report-media'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy report_media_owner_select on storage.objects as PERMISSIVE for SELECT to authenticated using (((bucket_id = 'report-media'::text) AND (((storage.foldername(name))[1] = (auth.uid())::text) OR public.is_app_admin())));

-- New accounts: profile, workspace and sign-up country.
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
CREATE TRIGGER on_auth_user_created_signup_country AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.set_signup_country_from_meta();

-- Live updates in the app.
alter publication supabase_realtime add table public.comments;
alter publication supabase_realtime add table public.conversations;
alter publication supabase_realtime add table public.messages;
alter publication supabase_realtime add table public.notifications;
alter publication supabase_realtime add table public.post_targets;
alter publication supabase_realtime add table public.posts;

-- The auth server calls this hook before creating a user (sign-up checks).
grant EXECUTE on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- Scheduled jobs. The ones that call edge functions read their address and
-- token from private.integration_keys (edge_base_url, dormancy_token), which
-- selfhost/setup.sql fills in.
select cron.schedule('purge-unconfirmed-signups', '40 3 * * *', 'select public.purge_unconfirmed_signups()');
select cron.schedule('sosial-channel-alerts', '0 1 * * *', '
    select net.http_post(
      url := (select value from private.integration_keys where name = ''edge_base_url'') || ''/functions/v1/channel-alerts'',
      headers := jsonb_build_object(
        ''Authorization'', ''Bearer '' || (select value from private.integration_keys where name = ''dormancy_token''),
        ''Content-Type'', ''application/json''
      ),
      body := ''{}''::jsonb,
      timeout_milliseconds := 120000
    )
  ');
select cron.schedule('sosial-dead-channel-inbox-purge', '20 3 * * *', ' select public.purge_dead_channel_inbox(); ');
select cron.schedule('sosial-enqueue-analytics-refresh', '*/15 * * * *', 'select public.enqueue_analytics_refresh()');
select cron.schedule('sosial-enqueue-due', '* * * * *', 'select public.enqueue_due_posts()');
select cron.schedule('sosial-enqueue-tokens', '*/15 * * * *', 'select public.enqueue_expiring_tokens()');
select cron.schedule('sosial-enqueue-unified-sync', '*/5 * * * *', ' select public.enqueue_unified_sync() ');
select cron.schedule('sosial-link-events-cleanup', '40 3 * * *', 'delete from public.link_events where created_at < now() - interval ''400 days''');
select cron.schedule('sosial-link-releases-prune', '50 3 * * *', 'select public.link_page_prune_releases(50)');
select cron.schedule('sosial-link-stats-cleanup', '50 3 * * *', 'delete from public.link_stats_daily where day < current_date - 400; delete from public.link_stats_dims where day < current_date - 400');
select cron.schedule('sosial-link-stats-rollup', '20 0 * * *', 'select public.link_stats_rollup(current_date - 1)');
select cron.schedule('sosial-prune-job-history', '25 3 * * *', ' select prune_job_history(); ');
select cron.schedule('sosial-publish-sweep', '* * * * *', 'select public.sweep_publish_state()');
select cron.schedule('sosial-reclaim-jobs', '* * * * *', 'select public.reclaim_stale_jobs()');
