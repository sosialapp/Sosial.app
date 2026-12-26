-- P349 · One-tap posting: channels whose network has no posting API (Substack).
--
-- At its time the post does not fail and is not published by the server. The
-- target becomes 'ready': the person gets a reminder (bell and phone push, or
-- an email when they have no phone app), opens the network with the text filled
-- in, posts it there and says so in Sosial. Only then is it 'sent'.
--
--   mark_target_ready(target)   worker: its time has come
--   target_posted(target)       person: I posted it        -> sent
--   target_skipped(target)      person: not this time      -> skipped, or back
--                               to a draft when nothing else is on the post
--
-- 'ready' counts as unfinished, so the post stays in the queue. The queue
-- triggers, the sweeps and the overdue watchdog (p82, p318) only look at
-- 'queued' and 'publishing' and leave it alone.
-- Run after p348 is committed. Run as supabase_admin.

begin;

alter table public.post_targets drop constraint if exists post_targets_status_check;
alter table public.post_targets add constraint post_targets_status_check
  check (status in ('pending', 'needs_approval', 'queued', 'publishing', 'ready', 'sent', 'failed', 'skipped'));

-- p36 plus 'ready' in the unfinished list.
create or replace function public.rollup_post_status(p_post_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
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
         count(*) filter (where status in ('queued', 'publishing', 'pending', 'needs_approval', 'ready')),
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

-- p60 plus Substack, and TikTok Business reads as TikTok.
create or replace function public.notif_provider_label(p text)
returns text
language sql
immutable
as $$
  select case p
    when 'x' then 'X'
    when 'instagram' then 'Instagram'
    when 'threads' then 'Threads'
    when 'bluesky' then 'Bluesky'
    when 'facebook' then 'Facebook'
    when 'tiktok' then 'TikTok'
    when 'tiktok_business' then 'TikTok'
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
    when 'substack' then 'Substack'
    else initcap(p)
  end;
$$;

-- "Published to Substack" is no news to the person who just pressed the button.
drop trigger if exists notif_target_status on public.post_targets;
create trigger notif_target_status
  after update of status on public.post_targets
  for each row
  when (new.status = 'failed' or (new.status = 'sent' and old.status <> 'ready'))
  execute function public.notif_on_target_status();

-- p303 plus the reminder.
drop trigger if exists notif_push on public.notifications;
create trigger notif_push
  after insert on public.notifications
  for each row
  when (new.kind in ('target_sent', 'target_failed', 'target_ready', 'channel_expired', 'channel_expiring', 'ticket_reply', 'zap_waiting', 'zap_report'))
  execute function public.notif_queue_push();

-- ----------------------------------------------------------------- worker ---
create or replace function public.mark_target_ready(p_target uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_post uuid;
  v_provider text;
  v_channel uuid;
  v_ws uuid;
  v_user uuid;
  v_text text;
  v_label text;
  v_note uuid;
  v_url text;
  v_token text;
begin
  update post_targets
     set status = 'ready', last_error = null, attempts = attempts + 1, updated_at = now()
   where id = p_target and status in ('queued', 'publishing')
  returning post_id, provider::text, channel_id into v_post, v_provider, v_channel;
  if v_post is null then return false; end if;

  select p.workspace_id,
         -- Whoever made the post, or the owner when they have left the team.
         case when exists (select 1 from workspace_members m
                            where m.workspace_id = p.workspace_id and m.user_id = p.created_by and m.status = 'active')
              then p.created_by else w.owner_id end,
         left(regexp_replace(coalesce(nullif(btrim(t.caption), ''), nullif(btrim(p.body), ''), nullif(btrim(p.title), ''), ''), '\s+', ' ', 'g'), 140)
    into v_ws, v_user, v_text
    from posts p
    join workspaces w on w.id = p.workspace_id
    join post_targets t on t.id = p_target
   where p.id = v_post;
  if v_user is null then return true; end if;

  v_label := public.notif_provider_label(v_provider);
  insert into notifications (workspace_id, user_id, kind, post_id, title, body, href)
  values (v_ws, v_user, 'target_ready', v_post,
          'Time to post on ' || v_label,
          coalesce(nullif(v_text, ''), 'Your post is ready. One tap to post it.'),
          '/post?filter=queue&ready=' || p_target::text)
  returning id into v_note;

  -- No phone app: an email instead. Never allowed to stop the reminder.
  if not exists (select 1 from push_tokens where user_id = v_user) then
    begin
      select value into v_url from private.integration_keys where name = 'edge_base_url';
      select value into v_token from private.integration_keys where name = 'dormancy_token';
      if coalesce(v_url, '') <> '' and coalesce(v_token, '') <> '' then
        perform net.http_post(
          url := v_url || '/functions/v1/post-ready-email',
          headers := jsonb_build_object('Authorization', 'Bearer ' || v_token, 'Content-Type', 'application/json'),
          body := jsonb_build_object('notification_id', v_note)
        );
      end if;
    exception when others then
      raise warning 'mark_target_ready email: %', sqlerrm;
    end;
  end if;
  return true;
end $$;

-- ----------------------------------------------------------------- person ---
-- The target, when this person may finish it. Locks it, so two taps count once.
create or replace function public.ready_target_for_me(p_target uuid)
returns public.post_targets
language plpgsql security definer set search_path = public as $$
declare
  t public.post_targets;
begin
  select * into t from post_targets where id = p_target for update;
  if t.id is null or auth.uid() is null or not exists (
    select 1 from posts p where p.id = t.post_id and public.is_workspace_member(p.workspace_id)
  ) then
    raise exception 'This post was not found.' using errcode = 'P0002';
  end if;
  if not public.member_can_use_channel(auth.uid(), t.channel_id) then
    raise exception 'You do not have access to this channel. Ask an owner or admin of your team.' using errcode = '42501';
  end if;
  return t;
end $$;

-- The reminder is done once nothing on the post waits for a tap.
create or replace function public.clear_ready_notice(p_post uuid)
returns void
language sql security definer set search_path = public as $$
  update notifications set read_at = now()
   where post_id = p_post and kind = 'target_ready' and read_at is null
     and not exists (select 1 from post_targets where post_id = p_post and status = 'ready');
$$;

create or replace function public.target_posted(p_target uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  t public.post_targets;
begin
  t := public.ready_target_for_me(p_target);
  if t.status = 'sent' then return; end if;
  if t.status <> 'ready' then
    raise exception 'This post is not waiting for you.' using errcode = 'P0001';
  end if;
  -- The network never told us the post's own address: link the profile.
  perform public.mark_target_sent(p_target, null,
    (select c.instance_url from connected_channels c where c.id = t.channel_id));
  perform public.clear_ready_notice(t.post_id);
end $$;

create or replace function public.target_skipped(p_target uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  t public.post_targets;
begin
  t := public.ready_target_for_me(p_target);
  if t.status = 'skipped' then return; end if;
  if t.status <> 'ready' then
    raise exception 'This post is not waiting for you.' using errcode = 'P0001';
  end if;
  if exists (select 1 from post_targets o
              where o.post_id = t.post_id and o.id <> t.id and o.status <> 'skipped') then
    update post_targets set status = 'skipped', updated_at = now() where id = t.id;
    perform public.rollup_post_status(t.post_id);
  else
    -- Nothing went out anywhere: keep it as a draft instead of calling it sent.
    update post_targets set status = 'pending', scheduled_at = null, updated_at = now() where post_id = t.post_id;
    update posts set status = 'draft', scheduled_at = null, updated_at = now() where id = t.post_id;
  end if;
  perform public.clear_ready_notice(t.post_id);
end $$;

-- ----------------------------------------------------------------- grants ---
revoke all on function public.mark_target_ready(uuid) from public, anon, authenticated;
revoke all on function public.ready_target_for_me(uuid) from public, anon, authenticated, service_role;
revoke all on function public.clear_ready_notice(uuid) from public, anon, authenticated;
revoke all on function public.target_posted(uuid) from public, anon;
revoke all on function public.target_skipped(uuid) from public, anon;
grant execute on function public.mark_target_ready(uuid) to service_role;
grant execute on function public.target_posted(uuid) to authenticated;
grant execute on function public.target_skipped(uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
