-- P312 · Team functions refuse people who are not on the team.
--
-- workspace_role() is NULL for a non-member, and in PL/pgSQL
-- "if not (NULL in ('owner', 'admin') or false)" does not run its branch, so
-- any signed-in user who knew the ids could cancel invites, remove members and
-- change grants, roles or billing access in someone else's team. create_invite
-- had the same flaw (fixed in p311). Only the role checks change here.

CREATE OR REPLACE FUNCTION public.cancel_invite(p_invite_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    coalesce(workspace_role(v_ws) in ('owner', 'admin'), false)
    or v_ws in (select id from workspaces where owner_id = auth.uid())
  ) then
    raise exception 'Only owners and admins can cancel invites.';
  end if;
  delete from invites where id = p_invite_id;
end $function$;

CREATE OR REPLACE FUNCTION public.set_member_grants(p_member_id uuid, p_providers provider_key[] DEFAULT '{}'::provider_key[], p_all_channels boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from workspace_members where id = p_member_id;
  if v_ws is null then
    raise exception 'Member not found.';
  end if;
  if not (
    coalesce(workspace_role(v_ws) in ('owner', 'admin'), false)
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
end $function$;

CREATE OR REPLACE FUNCTION public.remove_member(p_workspace_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if not coalesce(v_caller in ('owner', 'admin') or v_owner = auth.uid(), false) then
    raise exception 'Only owners and admins can remove members.';
  end if;
  select role into v_target from workspace_members
   where workspace_id = p_workspace_id and user_id = p_user_id and status = 'active';
  if v_caller = 'admin' and v_target in ('owner', 'admin') then
    raise exception 'Admins can only remove members.';
  end if;
  update workspace_members set status = 'removed'
   where workspace_id = p_workspace_id and user_id = p_user_id and status = 'active';
end $function$;

CREATE OR REPLACE FUNCTION public.set_member_role(p_member_id uuid, p_role team_role)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if v_caller is null or v_caller not in ('owner', 'admin') then
    raise exception 'Only owners and admins can change roles.';
  end if;
  update workspace_members set role = p_role where id = p_member_id;
end $function$;

CREATE OR REPLACE FUNCTION public.set_member_billing(p_member_id uuid, p_allowed boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    or coalesce(workspace_role(v_ws) = 'owner', false)
  ) then
    raise exception 'Only the workspace owner can choose who manages billing.';
  end if;
  if v_role <> 'admin' then
    raise exception 'Only admins can be allowed to manage billing.';
  end if;
  update workspace_members set can_manage_billing = coalesce(p_allowed, false) where id = p_member_id;
end $function$;
