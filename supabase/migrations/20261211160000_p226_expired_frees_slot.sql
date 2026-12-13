-- P226 · An expired account no longer holds a channel slot.
--
-- Until now every row that was not revoked counted against the plan's channel
-- pool, expired ones included, so a user with dead tokens had to press
-- Disconnect on each before they could add a new account. An expired account
-- can't post anyway: only CONNECTED rows count now, everywhere the pool is
-- measured (this trigger, channel_pool, the web OAuth start route and
-- import-channel-token). The row itself stays, with its Reconnect button and
-- its post history.
--
-- It also fixes reconnecting at the cap. The limit trigger is BEFORE INSERT,
-- and Postgres fires that for an upsert's proposed row even when it ends up
-- updating an existing one. import-channel-token upserts on
-- (workspace_id, provider, external_id), so signing an existing account in
-- again counted that account against itself and failed at the cap with
-- "Could not register the channel."
--
-- Now:
--   INSERT of a brand-new account   counts connected rows in the pool, as before.
--   INSERT that matches an existing row (an upsert revival): let through here;
--                                   the UPDATE that follows is checked below.
--   UPDATE back to 'connected' from expired / error / revoked: only when the
--                                   pool has room. Otherwise the row keeps its
--                                   status and says why. That covers the
--                                   worker's self-heal (refresh.ts turns an
--                                   expired channel back to connected when its
--                                   token proves valid) as well as reconnects.

create or replace function public.channel_pool_count(p_workspace_id uuid, p_skip uuid default null)
returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  where w.owner_id = (select owner_id from public.workspaces where id = p_workspace_id)
    and c.status = 'connected'
    and (p_skip is null or c.id <> p_skip);
$$;
revoke all on function public.channel_pool_count(uuid, uuid) from public, anon, authenticated;

create or replace function public.enforce_channel_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_limit integer;
begin
  select channels into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then return new; end if;
  -- The same account again (an upsert): the UPDATE trigger decides.
  if exists (
    select 1 from public.connected_channels c
    where c.workspace_id = new.workspace_id and c.provider = new.provider and c.external_id = new.external_id
  ) then
    return new;
  end if;
  if new.status = 'connected' and public.channel_pool_count(new.workspace_id) >= v_limit then
    raise exception 'CHANNEL_LIMIT: Your plan allows % connected channel% across your teams. Disconnect one or upgrade to add more.',
      v_limit, case when v_limit = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

create or replace function public.enforce_channel_revival_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_limit integer;
begin
  if new.status <> 'connected' or old.status = 'connected' then return new; end if;
  select channels into v_limit
    from public.plan_limits where plan = public.workspace_plan(new.workspace_id);
  if v_limit is null then return new; end if;
  if public.channel_pool_count(new.workspace_id, old.id) >= v_limit then
    -- No room: it stays as it was, and says so. Never an error, so the
    -- worker's health check and the upsert's token save still go through.
    new.status := old.status;
    new.last_error := format(
      'Your plan allows %s connected channel%s and they are all in use. Disconnect one, then reconnect this account.',
      v_limit, case when v_limit = 1 then '' else 's' end
    );
  end if;
  return new;
end $function$;

drop trigger if exists connected_channels_revival_limit on public.connected_channels;
create trigger connected_channels_revival_limit
  before update of status on public.connected_channels
  for each row execute function public.enforce_channel_revival_limit();

create or replace function public.channel_pool(p_workspace_id uuid)
returns jsonb
language plpgsql security definer stable set search_path = public as $$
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
    'used', public.channel_pool_count(p_workspace_id)
  );
end $$;

revoke all on function public.channel_pool(uuid) from public, anon;
grant execute on function public.channel_pool(uuid) to authenticated;
