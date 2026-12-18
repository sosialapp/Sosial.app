-- P300 · Zap page: approve, undo, autopilot (docs/zap-plan.md, Phase 4).
--
-- Zap can now act, but only through the paths Sosial already uses:
--   replies and DMs   a reply_comment / send_message job, like the inbox
--   posts             a normal scheduled post (posts + post_targets), like Create
--   rules             saved by /api/zap/actions with the same checks as a rule
--                     made by hand (dry run first); undone here
--
--   zap_decide()        approve, dismiss or undo one proposal. Owners and
--                       admins of a workspace on the Zap beta only
--   zap_approve_all()   every waiting reply and DM (and posts whose time is
--                       still ahead), sends spread out
--   zap_set_paused()    Pause All
--   zap_auto_send()     autopilot reply or DM (worker only)
--   zap_auto_post()     autopilot post (worker only)
--   zap_nudge()         one "Zap has N things for you" notification (and push)
--                       per owner or admin, at most every 3 hours
--
-- Every send job carries zap_action_id. A trigger moves the action to done or
-- failed when the job finishes. The worker re-checks right before sending
-- (apps/worker/src/sync.ts, passAutoSendGate): a teammate's reply, a deleted
-- comment, Pause All or autopilot switched off all stop it.
--
-- Undo: a reply or DM can be taken back until its job starts (human approvals
-- wait 15 seconds, autopilot 1 to 4 minutes); sent messages can't be unsent.
-- A post is deleted (from the networks too, where they allow it); a rule is
-- deleted.

begin;

-- ---------------------------------------------------------------- columns ---
alter table public.posts
  add column if not exists zap_action_id uuid references public.zap_actions (id) on delete set null;
create index if not exists posts_zap_action_idx on public.posts (zap_action_id) where zap_action_id is not null;

-- auto: Zap acted on its own (autopilot), not a person.
alter table public.zap_actions add column if not exists auto boolean not null default false;
create index if not exists zap_actions_auto_idx on public.zap_actions (workspace_id, decided_at desc) where auto;
create index if not exists zap_actions_status_idx on public.zap_actions (workspace_id, status, created_at desc);

-- ---------------------------------------------------------------- helpers ---
-- Owners and admins decide; members only see the feed.
create or replace function public.zap_can_manage(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_workspace_id and m.user_id = auth.uid()
       and m.status = 'active' and m.role::text in ('owner', 'admin'));
$$;

-- Mirror of apps/worker/src/autoReply.ts REPLY_LIMITS: [comment, message].
create or replace function public.zap_reply_limit(p_platform text, p_kind text)
returns integer
language sql immutable as $$
  select least(2000, coalesce((('{
    "facebook": [8000, 2000], "instagram": [2200, 1000], "threads": [500, 500], "x": [280, 10000],
    "bluesky": [300, 1000], "mastodon": [500, 500], "youtube": [10000, 10000], "linkedin": [1250, 1250],
    "telegram": [4096, 4096], "vk": [4096, 4096], "wordpress": [5000, 5000], "hashnode": [5000, 5000],
    "gmb": [4096, 4096], "tiktok_business": [2000, 6000]
  }'::jsonb -> p_platform) ->> (case when p_kind = 'comment' then 0 else 1 end))::integer, 2000));
$$;

-- Mirror of apps/worker/src/zapSkills.ts POST_NETWORKS caption limits.
create or replace function public.zap_caption_limit(p_provider text)
returns integer
language sql immutable as $$
  select coalesce(('{"facebook": 3000, "linkedin": 3000, "threads": 500, "bluesky": 300, "mastodon": 500,
    "telegram": 1024, "vk": 3000, "instagram": 2200, "tiktok": 2200}'::jsonb ->> p_provider)::integer, 0);
$$;

-- Errors a person sees start with "zap: " (the web strips it).
-- ------------------------------------------------------- send (internal) ---
create or replace function public.zap__send(p_action uuid, p_text text, p_actor uuid, p_delay integer, p_auto boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.zap_actions%rowtype;
  v_orig text;
  v_text text;
  v_channel uuid;
  v_platform text;
  v_conv uuid;
  v_status text;
  v_provider text;
  v_job bigint;
  v_at timestamptz := now() + make_interval(secs => greatest(0, least(coalesce(p_delay, 15), 3600)));
  c record;
  m record;
begin
  select * into a from public.zap_actions where id = p_action for update;
  if not found then raise exception 'zap: This was removed. Refresh the page.'; end if;
  if a.status <> 'proposed' then raise exception 'zap: This is already %.', a.status; end if;
  if a.kind not in ('reply', 'dm', 'handover') or a.target_kind is null or a.target_id is null then
    raise exception 'zap: This is not a reply.';
  end if;

  v_orig := btrim(coalesce(a.payload ->> 'text', ''));
  v_text := btrim(coalesce(p_text, ''));
  if v_text = '' then v_text := v_orig; end if;
  if v_text = '' then raise exception 'zap: Write a reply first.'; end if;

  if a.target_kind = 'comment' then
    select id, workspace_id, channel_id, platform, external_id, is_own into c
      from public.comments where id = a.target_id;
    if not found or c.workspace_id <> a.workspace_id then
      update public.zap_actions set status = 'expired', reason = 'The comment is gone.' where id = a.id;
      return jsonb_build_object('ok', false, 'status', 'expired', 'message', 'The comment is gone.');
    end if;
    v_channel := c.channel_id;
    v_platform := c.platform;
    if exists (select 1 from public.comments r
                where r.workspace_id = c.workspace_id and r.platform = c.platform
                  and r.parent_external_id = c.external_id and r.is_own) then
      update public.zap_actions set status = 'skipped', reason = 'Someone already replied to this comment.' where id = a.id;
      return jsonb_build_object('ok', false, 'status', 'skipped', 'message', 'Someone already replied to this comment.');
    end if;
  else
    select mm.id, mm.conversation_id, mm.sent_at, cv.workspace_id, cv.channel_id, cv.platform into m
      from public.messages mm join public.conversations cv on cv.id = mm.conversation_id
     where mm.id = a.target_id;
    if not found or m.workspace_id <> a.workspace_id then
      update public.zap_actions set status = 'expired', reason = 'The message is gone.' where id = a.id;
      return jsonb_build_object('ok', false, 'status', 'expired', 'message', 'The message is gone.');
    end if;
    v_channel := m.channel_id;
    v_platform := m.platform;
    v_conv := m.conversation_id;
    if exists (select 1 from public.messages o
                where o.conversation_id = m.conversation_id and o.direction = 'out' and o.sent_at > m.sent_at) then
      update public.zap_actions set status = 'skipped', reason = 'Someone already answered this message.' where id = a.id;
      return jsonb_build_object('ok', false, 'status', 'skipped', 'message', 'Someone already answered this message.');
    end if;
  end if;

  select status, provider::text into v_status, v_provider
    from public.connected_channels where id = v_channel and workspace_id = a.workspace_id;
  if not found then raise exception 'zap: That channel was removed from this workspace.'; end if;
  if v_status is distinct from 'connected' then raise exception 'zap: That channel is disconnected. Reconnect it in Connect.'; end if;
  if v_provider = 'x' then raise exception 'zap: Zap does not reply on X yet.'; end if;
  if char_length(v_text) > public.zap_reply_limit(v_platform, a.target_kind) then
    raise exception 'zap: Replies here are limited to % characters.', public.zap_reply_limit(v_platform, a.target_kind);
  end if;

  if a.target_kind = 'comment' then
    perform public.social_action_check(a.workspace_id, v_channel, 'social_comment_reply', 'comment replies', 60, 600);
  else
    perform public.social_action_check(a.workspace_id, v_channel, 'social_dm', 'direct messages', 60, 600);
  end if;

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    case when a.target_kind = 'comment' then 'reply_comment' else 'send_message' end,
    case when a.target_kind = 'comment'
      then jsonb_build_object('channel_id', v_channel, 'comment_id', a.target_id, 'text', v_text,
                              'zap_action_id', a.id, 'zap_auto', coalesce(p_auto, false))
      else jsonb_build_object('channel_id', v_channel, 'conversation_id', v_conv, 'text', v_text,
                              'zap_action_id', a.id, 'zap_auto', coalesce(p_auto, false))
    end,
    v_at,
    'zap_send:' || a.id::text || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text
  )
  returning id into v_job;

  update public.zap_actions
     set status = 'approved', auto = coalesce(p_auto, false), decided_by = p_actor, decided_at = now(),
         payload = payload || jsonb_build_object('sent_text', v_text, 'edited', v_text <> v_orig, 'send_at', v_at),
         result = coalesce(result, '{}'::jsonb) || jsonb_build_object('job_id', v_job)
   where id = a.id;
  return jsonb_build_object('ok', true, 'status', 'approved', 'send_at', v_at);
end;
$$;

-- ------------------------------------------------------- post (internal) ---
create or replace function public.zap__schedule(p_action uuid, p_actor uuid, p_when timestamptz, p_captions jsonb, p_auto boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.zap_actions%rowtype;
  v_at timestamptz;
  v_captions jsonb;
  v_post uuid;
  v_media uuid;
  v_body text := '';
  v_n integer := 0;
  v_skipped text[] := '{}';
  v_tz text;
  t record;
  v_caption text;
begin
  select * into a from public.zap_actions where id = p_action for update;
  if not found then raise exception 'zap: This was removed. Refresh the page.'; end if;
  if a.status <> 'proposed' then raise exception 'zap: This is already %.', a.status; end if;
  if a.kind <> 'post' then raise exception 'zap: This is not a post.'; end if;

  v_at := coalesce(p_when, nullif(a.payload ->> 'scheduled_at', '')::timestamptz);
  if v_at is null then raise exception 'zap: Pick a time first.'; end if;
  if v_at < now() + interval '5 minutes' then raise exception 'zap: That time has passed. Pick a time at least 5 minutes ahead.'; end if;
  if v_at > now() + interval '60 days' then raise exception 'zap: Pick a time within the next 60 days.'; end if;

  v_captions := case when jsonb_typeof(a.payload -> 'captions') = 'object' then a.payload -> 'captions' else '{}'::jsonb end;
  if p_captions is not null and jsonb_typeof(p_captions) = 'object' then
    v_captions := v_captions || (select coalesce(jsonb_object_agg(k, to_jsonb(btrim(v))), '{}'::jsonb)
                                   from jsonb_each_text(p_captions) e(k, v) where v_captions ? k);
  end if;

  v_media := nullif(a.payload ->> 'media_id', '')::uuid;
  if v_media is not null and not exists (
       select 1 from public.media_assets ma where ma.id = v_media and ma.workspace_id = a.workspace_id and ma.status = 'ready') then
    raise exception 'zap: The photo or video for this post is gone. Dismiss it and Zap will draft another.';
  end if;

  v_tz := coalesce(nullif(a.payload ->> 'timezone', ''), public.zap_timezone(a.workspace_id));
  insert into public.posts (workspace_id, created_by, client_id, title, body, status, scheduled_at, timezone, zap_action_id)
  values (a.workspace_id, p_actor, 'zap:' || a.id::text, left(coalesce(a.payload ->> 'topic', ''), 200), '',
          'queued', v_at, v_tz, a.id)
  returning id into v_post;
  if v_media is not null then
    insert into public.post_media (post_id, media_id, position) values (v_post, v_media, 0);
  end if;

  for t in
    select c.id, c.provider::text as provider, c.metadata
      from jsonb_array_elements(case when jsonb_typeof(a.payload -> 'targets') = 'array' then a.payload -> 'targets' else '[]'::jsonb end) e
      join public.connected_channels c on c.id = nullif(e ->> 'channel_id', '')::uuid
     where c.workspace_id = a.workspace_id
  loop
    v_caption := btrim(coalesce(v_captions ->> t.provider, ''));
    if v_caption = '' or public.zap_caption_limit(t.provider) = 0 then
      continue;
    elsif char_length(v_caption) > public.zap_caption_limit(t.provider) then
      raise exception 'zap: The % caption is longer than % characters.', initcap(t.provider), public.zap_caption_limit(t.provider);
    elsif t.provider in ('instagram', 'tiktok') and v_media is null then
      v_skipped := v_skipped || t.provider;
      continue;
    elsif t.provider = 'tiktok' and btrim(coalesce(t.metadata #>> '{ttDefaults,privacy}', '')) = '' then
      v_skipped := v_skipped || 'tiktok (pick an audience in its settings)';
      continue;
    end if;
    -- Same shape Create writes (apps/web/src/lib/posts.ts createPost).
    insert into public.post_targets (post_id, channel_id, provider, caption, format, options, status, scheduled_at, idempotency_key)
    values (v_post, t.id, t.provider::provider_key, v_caption, null, '{}'::jsonb, 'queued', v_at,
            'cloud:zap:' || a.id::text || ':' || t.id::text);
    if v_body = '' or t.provider in ('facebook', 'linkedin') then v_body := v_caption; end if;
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'zap: None of this post''s channels can take it now (disconnected, or it needs a photo).';
  end if;
  update public.posts set body = v_body where id = v_post;

  update public.zap_actions
     set status = 'done', auto = coalesce(p_auto, false), decided_by = p_actor, decided_at = now(), done_at = now(),
         payload = payload || jsonb_build_object('captions', v_captions, 'scheduled_at', v_at),
         result = coalesce(result, '{}'::jsonb) || jsonb_build_object('post_id', v_post, 'channels', v_n, 'skipped', to_jsonb(v_skipped))
   where id = a.id;
  return jsonb_build_object('ok', true, 'status', 'done', 'post_id', v_post, 'scheduled_at', v_at, 'channels', v_n, 'skipped', to_jsonb(v_skipped));
end;
$$;

-- ------------------------------------------------------- undo (internal) ---
create or replace function public.zap__undo(p_action uuid, p_actor uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a public.zap_actions%rowtype;
  v_job bigint;
  v_post uuid;
  v_published boolean;
  v_rule uuid;
begin
  select * into a from public.zap_actions where id = p_action for update;
  if not found then raise exception 'zap: This was removed. Refresh the page.'; end if;

  if a.kind in ('reply', 'dm', 'handover') then
    if a.status <> 'approved' then raise exception 'zap: Only a reply that is still waiting to send can be undone.'; end if;
    -- The action first: the job's status trigger then finds nothing to update.
    update public.zap_actions
       set status = 'proposed', auto = false, decided_by = null, decided_at = null,
           reason = 'Undone before sending.', result = coalesce(result, '{}'::jsonb) - 'job_id',
           payload = payload - 'sent_text' - 'edited' - 'send_at'
     where id = a.id;
    delete from public.job_queue
     where id = nullif(a.result ->> 'job_id', '')::bigint and status = 'queued'
     returning id into v_job;
    if v_job is null then raise exception 'zap: It is already on its way and can''t be undone.'; end if;
    return jsonb_build_object('ok', true, 'status', 'proposed');

  elsif a.kind = 'post' then
    if a.status <> 'done' then raise exception 'zap: Only a scheduled or published post can be undone.'; end if;
    v_post := nullif(a.result ->> 'post_id', '')::uuid;
    if exists (select 1 from public.post_targets where post_id = v_post and status not in ('queued', 'pending', 'sent', 'failed', 'skipped', 'needs_approval')) then
      raise exception 'zap: It is publishing right now. Try again in a minute.';
    end if;
    v_published := exists (select 1 from public.post_targets where post_id = v_post and status = 'sent');
    -- Keep the photo: deleting a post cleans up media no other post uses,
    -- and Zap's photos belong to the content bank.
    delete from public.post_media where post_id = v_post;
    -- Published copies are deleted from the networks by the posts delete
    -- trigger (p88), where the network allows it.
    delete from public.posts where id = v_post and workspace_id = a.workspace_id;
    if v_published or (a.plan_day is not null and a.plan_day < (now() at time zone public.zap_timezone(a.workspace_id))::date) then
      update public.zap_actions set status = 'undone', undone_at = now(), decided_by = p_actor where id = a.id;
      return jsonb_build_object('ok', true, 'status', 'undone', 'published', v_published);
    end if;
    update public.zap_actions
       set status = 'proposed', auto = false, decided_by = null, decided_at = null, done_at = null,
           reason = 'Undone. Approve it again or dismiss it.', result = coalesce(result, '{}'::jsonb) - 'post_id'
     where id = a.id;
    return jsonb_build_object('ok', true, 'status', 'proposed', 'published', false);

  elsif a.kind = 'rule' then
    if a.status <> 'done' then raise exception 'zap: Only a saved rule can be undone.'; end if;
    v_rule := nullif(a.result ->> 'rule_id', '')::uuid;
    delete from public.auto_reply_rules where id = v_rule and workspace_id = a.workspace_id;
    update public.zap_actions set status = 'undone', undone_at = now(), decided_by = p_actor where id = a.id;
    return jsonb_build_object('ok', true, 'status', 'undone');
  end if;
  raise exception 'zap: This can''t be undone.';
end;
$$;

-- -------------------------------------------------------- people decide ---
create or replace function public.zap_decide(
  p_action uuid,
  p_do text,
  p_text text default null,
  p_when timestamptz default null,
  p_captions jsonb default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_ws uuid;
  v_kind text;
  v_status text;
begin
  if v_uid is null then raise exception 'zap: Sign in first.'; end if;
  select workspace_id, kind, status into v_ws, v_kind, v_status from public.zap_actions where id = p_action;
  if v_ws is null or not public.zap_can_manage(v_ws) then raise exception 'zap: Not found, or only owners and admins can do this.'; end if;
  if not public.zap_enabled(v_ws) then raise exception 'zap: Zap is not on for this workspace.'; end if;

  if p_do = 'approve' then
    if v_kind in ('reply', 'dm', 'handover') then
      if v_kind = 'handover' and btrim(coalesce(p_text, '')) = '' then raise exception 'zap: Write the reply first.'; end if;
      return public.zap__send(p_action, p_text, v_uid, 15, false);
    elsif v_kind = 'post' then
      return public.zap__schedule(p_action, v_uid, p_when, p_captions, false);
    elsif v_kind = 'rule' then
      raise exception 'zap: Save rules from the Zap page on the web.';
    end if;
    raise exception 'zap: This can''t be approved.';
  elsif p_do = 'dismiss' then
    update public.zap_actions set status = 'rejected', decided_by = v_uid, decided_at = now()
     where id = p_action and status = 'proposed';
    if not found then raise exception 'zap: This is already %.', v_status; end if;
    return jsonb_build_object('ok', true, 'status', 'rejected');
  elsif p_do = 'undo' then
    return public.zap__undo(p_action, v_uid);
  end if;
  raise exception 'zap: Unknown choice.';
end;
$$;

-- Everything waiting that needs no words from a person: replies and DMs
-- (spread 20 seconds apart) and posts whose time is still ahead.
create or replace function public.zap_approve_all(p_workspace_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v jsonb;
  v_i integer := 0;
  v_sent integer := 0;
  v_posts integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_error text;
begin
  if v_uid is null then raise exception 'zap: Sign in first.'; end if;
  if not public.zap_can_manage(p_workspace_id) then raise exception 'zap: Only owners and admins can do this.'; end if;
  if not public.zap_enabled(p_workspace_id) then raise exception 'zap: Zap is not on for this workspace.'; end if;
  for r in
    select id, kind from public.zap_actions
     where workspace_id = p_workspace_id and status = 'proposed'
       and (kind in ('reply', 'dm')
            or (kind = 'post' and nullif(payload ->> 'scheduled_at', '')::timestamptz > now() + interval '5 minutes'))
     order by created_at
     limit 50
  loop
    begin
      if r.kind = 'post' then
        v := public.zap__schedule(r.id, v_uid, null, null, false);
        v_posts := v_posts + 1;
      else
        v := public.zap__send(r.id, null, v_uid, 15 + v_i * 20, false);
        if (v ->> 'ok')::boolean then v_sent := v_sent + 1; v_i := v_i + 1; else v_skipped := v_skipped + 1; end if;
      end if;
    exception when others then
      v_failed := v_failed + 1;
      v_error := regexp_replace(sqlerrm, '^zap: ', '');
    end;
  end loop;
  return jsonb_build_object('ok', true, 'sent', v_sent, 'posts', v_posts, 'skipped', v_skipped, 'failed', v_failed, 'error', v_error);
end;
$$;

create or replace function public.zap_set_paused(p_workspace_id uuid, p_paused boolean)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.zap_can_manage(p_workspace_id) then raise exception 'zap: Only owners and admins can do this.'; end if;
  if not public.zap_enabled(p_workspace_id) then raise exception 'zap: Zap is not on for this workspace.'; end if;
  insert into public.zap_settings (workspace_id, paused, updated_by)
  values (p_workspace_id, coalesce(p_paused, true), auth.uid())
  on conflict (workspace_id) do update set paused = excluded.paused, updated_at = now(), updated_by = excluded.updated_by;
  return coalesce(p_paused, true);
end;
$$;

-- ---------------------------------------------------------------- autopilot ---
-- Most autopilot sends in a rolling day (guardrails.auto_daily, default 30).
create or replace function public.zap_auto_room(p_workspace_id uuid)
returns integer
language sql stable security definer set search_path = public as $$
  select greatest(0,
           least(500, greatest(0, coalesce(case when (s.guardrails ->> 'auto_daily') ~ '^\d{1,4}$'
                                                then (s.guardrails ->> 'auto_daily')::integer end, 30)))
           - (select count(*)::integer from public.zap_actions a
               where a.workspace_id = p_workspace_id and a.auto and a.decided_at > now() - interval '1 day'))
    from public.zap_settings s where s.workspace_id = p_workspace_id;
$$;

create or replace function public.zap_auto_send(p_action uuid, p_delay integer)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.zap_actions where id = p_action;
  if v_ws is null then return jsonb_build_object('ok', false, 'message', 'not found'); end if;
  if public.zap_worker_settings(v_ws) is null then return jsonb_build_object('ok', false, 'message', 'Zap is paused or off'); end if;
  if coalesce(public.zap_auto_room(v_ws), 0) <= 0 then return jsonb_build_object('ok', false, 'message', 'autopilot daily limit reached'); end if;
  return public.zap__send(p_action, null, null, greatest(60, coalesce(p_delay, 120)), true);
exception when others then
  return jsonb_build_object('ok', false, 'message', regexp_replace(sqlerrm, '^zap: ', ''));
end;
$$;

create or replace function public.zap_auto_post(p_action uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_owner uuid;
begin
  select a.workspace_id, w.owner_id into v_ws, v_owner
    from public.zap_actions a join public.workspaces w on w.id = a.workspace_id where a.id = p_action;
  if v_ws is null then return jsonb_build_object('ok', false, 'message', 'not found'); end if;
  if public.zap_worker_settings(v_ws) is null then return jsonb_build_object('ok', false, 'message', 'Zap is paused or off'); end if;
  if coalesce(public.zap_auto_room(v_ws), 0) <= 0 then return jsonb_build_object('ok', false, 'message', 'autopilot daily limit reached'); end if;
  return public.zap__schedule(p_action, v_owner, null, null, true);
exception when others then
  return jsonb_build_object('ok', false, 'message', regexp_replace(sqlerrm, '^zap: ', ''));
end;
$$;

-- ------------------------------------------------------- send results ---
create or replace function public.zap_sync_send_status()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_action uuid;
begin
  v_action := nullif(new.payload ->> 'zap_action_id', '')::uuid;
  if v_action is null then return new; end if;
  if new.status = 'done' then
    update public.zap_actions set status = 'done', done_at = coalesce(done_at, now()), reason = null
     where id = v_action and status in ('approved', 'failed');
  elsif new.status in ('failed', 'dead') then
    update public.zap_actions set status = 'failed', reason = left(coalesce(new.last_error, 'Sending failed.'), 1000)
     where id = v_action and status = 'approved';
  end if;
  return new;
exception when others then
  -- Bookkeeping must never break job completion.
  return new;
end;
$$;
drop trigger if exists job_queue_zap_status on public.job_queue;
create trigger job_queue_zap_status
  after update of status on public.job_queue
  for each row
  when (new.payload ? 'zap_action_id')
  execute function public.zap_sync_send_status();

-- ----------------------------------------------------------------- nudges ---
create or replace function public.zap_nudge(p_workspace_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_replies integer;
  v_people integer;
  v_posts integer;
  v_total integer;
  v_body text;
  v_n integer := 0;
  u record;
begin
  select count(*) filter (where kind in ('reply', 'dm')),
         count(*) filter (where kind = 'handover'),
         count(*) filter (where kind = 'post')
    into v_replies, v_people, v_posts
    from public.zap_actions where workspace_id = p_workspace_id and status = 'proposed';
  v_total := v_replies + v_people + v_posts;
  if v_total = 0 then return 0; end if;
  v_body := concat_ws(', ',
    case when v_replies > 0 then v_replies || case when v_replies = 1 then ' reply to approve' else ' replies to approve' end end,
    case when v_people > 0 then v_people || case when v_people = 1 then ' message needs you' else ' messages need you' end end,
    case when v_posts > 0 then v_posts || case when v_posts = 1 then ' post to approve' else ' posts to approve' end end) || '.';
  for u in
    select m.user_id from public.workspace_members m
     where m.workspace_id = p_workspace_id and m.status = 'active' and m.role::text in ('owner', 'admin') and m.user_id is not null
  loop
    if not exists (select 1 from public.notifications n
                    where n.user_id = u.user_id and n.workspace_id = p_workspace_id and n.kind = 'zap_waiting'
                      and n.created_at > now() - interval '3 hours') then
      insert into public.notifications (workspace_id, user_id, kind, title, body, href)
      values (p_workspace_id, u.user_id, 'zap_waiting',
              case when v_total = 1 then 'Zap has 1 thing for you' else 'Zap has ' || v_total || ' things for you' end,
              v_body, '/zap');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

-- Push for the nudge too (same trigger as p143, one more kind).
drop trigger if exists notif_push on public.notifications;
create trigger notif_push
  after insert on public.notifications
  for each row
  when (new.kind in ('target_sent', 'target_failed', 'channel_expired', 'channel_expiring', 'ticket_reply', 'zap_waiting'))
  execute function public.notif_queue_push();

-- ----------------------------------------------------------------- expiry ---
-- p299 plus: rule cards after 7 days, and a send that never finished.
create or replace function public.zap_expire_proposals(p_workspace_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
  v_m integer;
begin
  update public.zap_actions a set status = 'expired'
   where a.workspace_id = p_workspace_id
     and ((a.kind = 'post' and a.status in ('thinking', 'proposed')
           and (a.plan_day < (now() at time zone public.zap_timezone(p_workspace_id))::date
                -- A crashed run must not hold its day.
                or (a.status = 'thinking' and a.created_at < now() - interval '1 hour')))
       or (a.kind in ('reply', 'dm', 'handover', 'rule') and a.status = 'proposed' and a.created_at < now() - interval '7 days'));
  get diagnostics v_n = row_count;
  update public.zap_actions a set status = 'failed', reason = 'Sending did not finish.'
   where a.workspace_id = p_workspace_id and a.status = 'approved' and a.kind in ('reply', 'dm', 'handover')
     and a.decided_at < now() - interval '1 day'
     and not exists (select 1 from public.job_queue j
                      where j.id = nullif(a.result ->> 'job_id', '')::bigint and j.status in ('queued', 'running'));
  get diagnostics v_m = row_count;
  return v_n + v_m;
end;
$$;

-- ------------------------------------------------------------------ grants ---
do $$
declare f text;
begin
  foreach f in array array[
    'zap__send(uuid, text, uuid, integer, boolean)', 'zap__schedule(uuid, uuid, timestamptz, jsonb, boolean)',
    'zap__undo(uuid, uuid)', 'zap_sync_send_status()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array[
    'zap_auto_room(uuid)', 'zap_auto_send(uuid, integer)', 'zap_auto_post(uuid)', 'zap_nudge(uuid)', 'zap_expire_proposals(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'zap_decide(uuid, text, text, timestamptz, jsonb)', 'zap_approve_all(uuid)', 'zap_set_paused(uuid, boolean)',
    'zap_can_manage(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array['zap_reply_limit(text, text)', 'zap_caption_limit(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
