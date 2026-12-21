-- P311 · Team invites can be accepted again.
--
-- notif_on_accept_invite (p48/p53) read new.user_id, but it fires on
-- public.invites, which has no user_id column. Every accept_invite raised
-- 'record "new" has no field "user_id"' and rolled the join back, for new and
-- existing users alike.
--
--   1. The trigger takes the joiner from the session (else the invited email),
--      and a notification problem can never undo a join again.
--   2. accept_invite is safe to repeat (second click, both devices), never
--      changes the role of someone already on the team, and moves the account
--      to the joined team so web and phone both open it.
--   3. create_invite refuses up front when the team is full or the person is
--      already on it, instead of emailing an invite that cannot be accepted.
--   4. my_invites lists the caller's own pending invites (the app's Join prompt).

-- ------------------------------------------------------ 1. notification ---
create or replace function public.notif_on_accept_invite()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid := new.workspace_id;
  v_uid uuid := auth.uid();
  v_name text;
  v_wsname text;
  v_admin uuid;
begin
  if v_uid is null then
    select id into v_uid from public.profiles where lower(email) = lower(new.email) limit 1;
  end if;
  if v_uid is null then return null; end if;

  select coalesce(nullif(full_name, ''), split_part(email, '@', 1)) into v_name
    from public.profiles where id = v_uid;
  v_name := coalesce(nullif(v_name, ''), 'A teammate');
  select name into v_wsname from public.workspaces where id = v_ws;
  v_wsname := coalesce(nullif(v_wsname, ''), 'the workspace');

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
exception when others then
  raise warning 'notif_on_accept_invite: %', sqlerrm;
  return null;
end $$;

-- ----------------------------------------------------- 2. accept_invite ---
create or replace function public.accept_invite(p_token uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv invites%rowtype;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_member_id uuid;
  v_active boolean;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.';
  end if;
  select * into v_inv from invites where token = p_token for update;
  if not found then
    raise exception 'Invite not found.';
  end if;
  if v_email = '' or lower(v_inv.email) <> v_email then
    raise exception 'This invite was sent to a different email address.';
  end if;

  v_active := exists (
    select 1 from workspace_members
     where workspace_id = v_inv.workspace_id and user_id = auth.uid() and status = 'active'
  );

  if not v_active then
    -- Used by someone since removed from the team: they need a new invite.
    if v_inv.accepted_at is not null then
      raise exception 'Invite already accepted.';
    end if;
    if v_inv.expires_at < now() then
      raise exception 'Invite expired.';
    end if;
    insert into workspace_members (workspace_id, user_id, email, role, status, all_channels)
    values (v_inv.workspace_id, auth.uid(), v_inv.email, v_inv.role, 'active', v_inv.all_channels)
    on conflict (workspace_id, email) do update set
      user_id = excluded.user_id,
      role = excluded.role,
      status = 'active',
      all_channels = excluded.all_channels
    returning id into v_member_id;
    -- Replace grants to match the invite exactly (a re-invited member should
    -- not keep stale access); providers are ignored when the invite grants all.
    delete from member_channel_grants where member_id = v_member_id;
    if not v_inv.all_channels and coalesce(cardinality(v_inv.providers), 0) > 0 then
      insert into member_channel_grants (member_id, provider)
      select v_member_id, unnest(v_inv.providers)
      on conflict do nothing;
    end if;
  end if;

  if v_inv.accepted_at is null then
    update invites set accepted_at = now() where id = v_inv.id;
  end if;
  update profiles set active_workspace_id = v_inv.workspace_id where id = auth.uid();
  return v_inv.workspace_id;
end $$;

-- ----------------------------------------------------- 3. create_invite ---
create or replace function public.create_invite(
  p_workspace_id uuid,
  p_email text,
  p_role team_role default 'member',
  p_all_channels boolean default false,
  p_providers provider_key[] default '{}'
)
returns invites
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(p_email));
  v_row invites%rowtype;
  v_providers provider_key[] := coalesce(p_providers, '{}');
  v_limit integer;
begin
  if v_email = '' or v_email not like '%@%.%' then
    raise exception 'Enter a valid email address.';
  end if;
  if p_role = 'owner' then
    raise exception 'Cannot invite another owner.';
  end if;
  if not (
    -- coalesce: a non-member's role is NULL, and 'not NULL' would let them through.
    coalesce(workspace_role(p_workspace_id) in ('owner', 'admin'), false)
    or p_workspace_id in (select id from workspaces where owner_id = auth.uid())
  ) then
    raise exception 'Only owners and admins can invite.';
  end if;
  if exists (
    select 1 from workspace_members
     where workspace_id = p_workspace_id and lower(email) = v_email and status = 'active'
  ) then
    raise exception 'They are already on this team.';
  end if;
  -- Same count as enforce_seat_limit, which would refuse the join later.
  v_limit := workspace_limit(p_workspace_id, 'users')::integer;
  if v_limit is not null and (
    select count(*) from workspace_members
     where workspace_id = p_workspace_id and status <> 'removed'
  ) >= v_limit then
    raise exception 'Your plan includes % team member%. Upgrade to invite more people.',
      v_limit, case when v_limit = 1 then '' else 's' end;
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

-- -------------------------------------------------------- 4. my_invites ---
create or replace function public.my_invites()
returns table (token uuid, team_name text, inviter_name text)
language sql stable security definer set search_path = public as $$
  select i.token,
         coalesce(nullif(w.name, ''), 'a team'),
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), 'A teammate')
    from invites i
    join workspaces w on w.id = i.workspace_id
    left join profiles p on p.id = i.invited_by
   where auth.uid() is not null
     and lower(i.email) = lower(nullif(auth.jwt() ->> 'email', ''))
     and i.accepted_at is null
     and i.expires_at > now()
     and not exists (
       select 1 from workspace_members m
        where m.workspace_id = i.workspace_id and m.user_id = auth.uid() and m.status = 'active'
     )
   order by i.created_at desc;
$$;
revoke all on function public.my_invites() from public, anon;
grant execute on function public.my_invites() to authenticated;

revoke all on function public.create_invite(uuid, text, team_role, boolean, provider_key[]) from public, anon;
grant execute on function public.create_invite(uuid, text, team_role, boolean, provider_key[]) to authenticated;
