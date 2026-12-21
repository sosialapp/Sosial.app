-- P316 - Channel limits: two helper functions were missing.
--
-- p294 calls channel_stored_count() and channel_switch_enabled(), which never
-- made it into this repository. With paid plans on (SOSIAL_SELF_HOSTED=0) free
-- workspaces could not connect a channel, and paid ones could not once a
-- limit applied. In every setup channel_pool() failed, so the Channels page
-- could not show how many channels are in use.
--
-- Switching channels on and off is not part of Sosial open source, so
-- channel_switch_enabled() always says no and set_channel_active() refuses.
begin;

create or replace function public.channel_switch_enabled(p_workspace_id uuid)
returns boolean
language sql immutable set search_path = public as $$
  select false;
$$;
revoke all on function public.channel_switch_enabled(uuid) from public, anon;
grant execute on function public.channel_switch_enabled(uuid) to authenticated, service_role;

-- Channels held across every team the owner runs. Expired, revoked and error
-- rows do not hold a slot.
create or replace function public.channel_stored_count(p_workspace_id uuid, p_skip uuid default null)
returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  where w.owner_id = (select owner_id from public.workspaces where id = p_workspace_id)
    and c.status in ('connected', 'inactive')
    and (p_skip is null or c.id <> p_skip);
$$;
revoke all on function public.channel_stored_count(uuid, uuid) from public, anon, authenticated;

create or replace function public.set_channel_active(p_channel_id uuid, p_active boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Channel switching is not enabled for this workspace.' using errcode = '42501';
end $$;
revoke all on function public.set_channel_active(uuid, boolean) from public, anon;
grant execute on function public.set_channel_active(uuid, boolean) to authenticated, service_role;

commit;
