-- P346: when a plan allows fewer channels than are connected, the extra ones
-- pause and the workspace owner picks which stay on.
--
--   * An owner over their channel limit for an hour (failed payment, cancelled
--     or smaller plan) keeps the channels connected first; the rest become
--     'inactive'. The hour covers renewals whose webhook arrives a bit late.
--   * Nothing is deleted: logins, posts, messages and stats stay.
--   * The owner can switch one off and another on (set_channel_active).
--   * A bigger limit turns paused channels back on by itself, oldest first.
--
-- Only matters with paid plans on (SOSIAL_SELF_HOSTED=0). A self-hosted
-- workspace has no channel limit, so nothing is ever paused there.
-- Safe to run twice.
begin;

-- A paused channel is 'inactive': still stored, but nothing is posted or synced.
alter table public.connected_channels drop constraint if exists connected_channels_status_check;
alter table public.connected_channels add constraint connected_channels_status_check
  check (status in ('connected', 'expired', 'revoked', 'error', 'inactive'));

-- The channel limit when the plan paused this channel. Null = not paused by the plan.
alter table public.connected_channels
  add column if not exists plan_paused_limit integer;

-- Owners over their limit, and since when.
create table if not exists public.channel_over_limit (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  since timestamptz not null default now()
);
alter table public.channel_over_limit enable row level security;
revoke all on public.channel_over_limit from public, anon, authenticated;
grant select, insert, update, delete on public.channel_over_limit to service_role;

-- ------------------------------------------------ a paused inbox is kept ---
-- p142 deletes the messages and comments of a channel that was not
-- 'connected' for 7 days. A paused channel is not dead.
create or replace function public.track_channel_dead_since()
returns trigger
language plpgsql as $$
begin
  if new.status in ('connected', 'inactive') then
    new.dead_since := null;
  elsif new.dead_since is null then
    new.dead_since := now();
  end if;
  return new;
end $$;

update public.connected_channels set dead_since = null
 where status = 'inactive' and dead_since is not null;

create or replace function public.purge_dead_channel_inbox(p_grace interval default interval '7 days')
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
begin
  select coalesce(array_agg(id), '{}') into v_ids
    from public.connected_channels
   where status not in ('connected', 'inactive')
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
revoke all on function public.purge_dead_channel_inbox(interval) from public, anon, authenticated;

-- ---------------------------------------------------------------- counts ---
-- Same as p226 / p316.
create or replace function public.channel_pool_count(p_workspace_id uuid, p_skip uuid default null)
returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  join public.workspaces here on here.id = p_workspace_id
  where w.owner_id = here.owner_id
    and w.is_payg = here.is_payg
    and c.status = 'connected'
    and (p_skip is null or c.id <> p_skip);
$$;
revoke all on function public.channel_pool_count(uuid, uuid) from public, anon, authenticated;

-- Every stored account, paused ones included: what a NEW account is checked against.
create or replace function public.channel_stored_count(p_workspace_id uuid, p_skip uuid default null)
returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  join public.workspaces here on here.id = p_workspace_id
  where w.owner_id = here.owner_id
    and w.is_payg = here.is_payg
    and c.status in ('connected', 'inactive')
    and (p_skip is null or c.id <> p_skip);
$$;
revoke all on function public.channel_stored_count(uuid, uuid) from public, anon, authenticated;

create or replace function public.channel_plan_paused_count(p_workspace_id uuid, p_skip uuid default null)
returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  where w.owner_id = (select owner_id from public.workspaces where id = p_workspace_id)
    and not w.is_payg
    and c.status = 'inactive'
    and c.plan_paused_limit is not null
    and (p_skip is null or c.id <> p_skip);
$$;
revoke all on function public.channel_plan_paused_count(uuid, uuid) from public, anon, authenticated;

-- 'used' leaves out channels the plan paused, so an expired account can still
-- be reconnected when there is room for it. switch_enabled shows the switches.
create or replace function public.channel_pool(p_workspace_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_paused integer;
begin
  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.is_workspace_member(p_workspace_id)
    or public.is_app_admin()
  ) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  v_paused := public.channel_plan_paused_count(p_workspace_id);
  return jsonb_build_object(
    'cap', public.channel_total_limit(p_workspace_id),
    'used', public.channel_stored_count(p_workspace_id) - v_paused,
    'active_cap', public.workspace_limit(p_workspace_id, 'channels'),
    'active_used', public.channel_pool_count(p_workspace_id),
    'plan_paused', v_paused,
    'switch_enabled', public.channel_switch_enabled(p_workspace_id)
      or (v_paused > 0 and exists (
        select 1 from public.workspaces where id = p_workspace_id and owner_id = auth.uid()
      ))
  );
end $function$;
revoke all on function public.channel_pool(uuid) from public, anon;
grant execute on function public.channel_pool(uuid) to authenticated, service_role;

-- --------------------------------------------------------------- trigger ---
-- p294, plus: channels the plan paused do not take the place of an account
-- coming back, and the mark goes away when a channel leaves 'inactive'.
create or replace function public.enforce_channel_revival_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_active_limit integer;
  v_total_limit integer;
begin
  if new.status = old.status then return new; end if;
  if new.status not in ('connected', 'inactive') then
    new.plan_paused_limit := null;
    return new;
  end if;

  v_active_limit := public.workspace_limit(new.workspace_id, 'channels')::integer;
  v_total_limit := public.channel_total_limit(new.workspace_id);

  if v_total_limit is not null then
    if old.status not in ('connected', 'inactive')
      and public.channel_stored_count(new.workspace_id, old.id)
        - public.channel_plan_paused_count(new.workspace_id, old.id) >= v_total_limit then
      new.status := old.status;
      new.last_error := format(
        'Your plan allows %s connected channel%s and they are all in use. Disconnect one, then reconnect this account.',
        v_total_limit, case when v_total_limit = 1 then '' else 's' end
      );
      return new;
    end if;

    if new.status = 'connected'
      and v_active_limit is not null
      and public.channel_pool_count(new.workspace_id, old.id) >= v_active_limit then
      if v_total_limit > v_active_limit then
        new.status := 'inactive';
        if old.status = 'inactive' then
          new.last_error := format(
            'You can use %s channels at once. Switch another account off first.',
            v_active_limit
          );
        end if;
      else
        new.status := old.status;
        new.last_error := format(
          'Your plan allows %s connected channel%s and they are all in use. Disconnect one, then reconnect this account.',
          v_active_limit, case when v_active_limit = 1 then '' else 's' end
        );
      end if;
    end if;
  end if;

  if new.status <> 'inactive' then new.plan_paused_limit := null; end if;
  return new;
end $function$;

-- ---------------------------------------------------------------- switch ---
-- For an owner whose plan paused channels.
create or replace function public.set_channel_active(p_channel_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ws uuid;
  v_owner uuid;
  v_payg boolean;
  v_status text;
  v_limit integer;
  v_after text;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select c.workspace_id, w.owner_id, w.is_payg into v_ws, v_owner, v_payg
    from public.connected_channels c
    join public.workspaces w on w.id = c.workspace_id
    where c.id = p_channel_id;
  if v_ws is null then
    raise exception 'Channel not found.' using errcode = 'P0002';
  end if;
  if v_owner is distinct from auth.uid() then
    raise exception 'Only the workspace owner can choose which channels stay on.' using errcode = '42501';
  end if;
  if v_payg or public.channel_plan_paused_count(v_ws) = 0 then
    raise exception 'Channel switching is not enabled for this workspace.' using errcode = '42501';
  end if;

  -- One change at a time per owner, so two taps cannot pass the limit together.
  perform pg_advisory_xact_lock(hashtext('channel_limit:' || v_owner::text));
  select status into v_status from public.connected_channels where id = p_channel_id for update;
  v_limit := public.workspace_limit(v_ws, 'channels')::integer;

  if p_active then
    if v_status = 'connected' then
      return jsonb_build_object('ok', true, 'status', 'connected');
    end if;
    if v_status <> 'inactive' then
      raise exception 'Reconnect this account before using it.' using errcode = 'P0001';
    end if;
    if v_limit is not null
      and public.channel_pool_count(v_ws, p_channel_id) >= v_limit then
      raise exception 'CHANNEL_ACTIVE_LIMIT: You can use % channels at once. Switch another account off first.', v_limit
        using errcode = 'P0001';
    end if;
    update public.connected_channels
      set status = 'connected', last_error = null
      where id = p_channel_id
      returning status into v_after;
    if v_after <> 'connected' then
      raise exception 'CHANNEL_ACTIVE_LIMIT: You can use % channels at once. Switch another account off first.', v_limit
        using errcode = 'P0001';
    end if;
    return jsonb_build_object('ok', true, 'status', 'connected');
  end if;

  if v_status = 'connected' then
    update public.connected_channels
      set status = 'inactive', last_error = null,
          plan_paused_limit = v_limit
      where id = p_channel_id;
    v_status := 'inactive';
  end if;
  return jsonb_build_object('ok', true, 'status', v_status);
end $function$;
revoke all on function public.set_channel_active(uuid, boolean) from public, anon;
grant execute on function public.set_channel_active(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------- sweep ---
create or replace function public.apply_channel_limits(p_wait interval default interval '1 hour')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  ch record;
  v_limit integer;
  v_connected integer;
  v_changed integer := 0;
  v_after text;
begin
  if public.is_self_hosted() then return 0; end if;

  for r in
    select w.owner_id,
           count(*) filter (where c.plan_paused_limit is not null) as paused
      from public.connected_channels c
      join public.workspaces w on w.id = c.workspace_id
     where not w.is_payg and w.owner_id is not null
       and c.status in ('connected', 'inactive')
     group by w.owner_id
    having count(*) filter (where c.status = 'connected') > (select min(channels) from public.plan_limits)
        or count(*) filter (where c.plan_paused_limit is not null) > 0
        or exists (select 1 from public.channel_over_limit o where o.owner_id = w.owner_id)
  loop
    perform pg_advisory_xact_lock(hashtext('channel_limit:' || r.owner_id::text));
    v_limit := public.owner_limit(r.owner_id, 'channels')::integer;
    select count(*) into v_connected
      from public.connected_channels c join public.workspaces w on w.id = c.workspace_id
     where w.owner_id = r.owner_id and not w.is_payg and c.status = 'connected';

    if v_limit is not null and v_connected > v_limit then
      insert into public.channel_over_limit (owner_id) values (r.owner_id) on conflict do nothing;
      if exists (
        select 1 from public.channel_over_limit where owner_id = r.owner_id and since <= now() - p_wait
      ) then
        update public.connected_channels
           set status = 'inactive', last_error = null, plan_paused_limit = v_limit
         where id in (
           select c.id from public.connected_channels c join public.workspaces w on w.id = c.workspace_id
            where w.owner_id = r.owner_id and not w.is_payg and c.status = 'connected'
            order by c.connected_at, c.id offset v_limit
         );
        v_changed := v_changed + v_connected - v_limit;
        delete from public.channel_over_limit where owner_id = r.owner_id;
      end if;
      continue;
    end if;

    delete from public.channel_over_limit where owner_id = r.owner_id;
    if r.paused = 0 then continue; end if;

    -- Only a limit that went UP turns channels back on. A free place because
    -- the owner just switched one off stays free for the one they want.
    for ch in
      select c.id from public.connected_channels c join public.workspaces w on w.id = c.workspace_id
       where w.owner_id = r.owner_id and not w.is_payg and c.status = 'inactive'
         and c.plan_paused_limit is not null
         and (v_limit is null or v_limit > c.plan_paused_limit)
       order by c.connected_at, c.id
    loop
      exit when v_limit is not null and v_connected >= v_limit;
      update public.connected_channels set status = 'connected', last_error = null
       where id = ch.id returning status into v_after;
      if v_after = 'connected' then
        v_connected := v_connected + 1;
        v_changed := v_changed + 1;
      end if;
    end loop;
    update public.connected_channels c set plan_paused_limit = v_limit
      from public.workspaces w
     where w.id = c.workspace_id and w.owner_id = r.owner_id and not w.is_payg
       and c.status = 'inactive' and c.plan_paused_limit is not null
       and v_limit is not null and c.plan_paused_limit <> v_limit;
  end loop;
  return v_changed;
end $$;
revoke all on function public.apply_channel_limits(interval) from public, anon, authenticated;
grant execute on function public.apply_channel_limits(interval) to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'sosial-apply-channel-limits';
    perform cron.schedule('sosial-apply-channel-limits', '*/5 * * * *', 'select public.apply_channel_limits()');
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
