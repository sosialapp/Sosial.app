-- p391: removing a member must cut their credentials off from the team.
--
-- Verification on 31 Dec 2026 found that a removed admin's home-workspace API
-- key and OAuth grant stayed alive: verifyApiKey skipped active membership for
-- the home workspace, OAuth refresh never rechecked membership, and removal
-- did not revoke workspace_api_keys, oauth_grants or pending codes.
--
-- This migration adds defence in depth:
--   1. A trigger revokes the removed member's API keys and OAuth grants/codes
--      in that workspace (owner credentials are untouched).
--   2. Existing removed members get the same cleanup now.
--   3. member_channel_limit returns no channels for a non-member instead of NULL
--      (which meant unlimited), while active owners/admins keep no limit.
--   4. post_needs_approval fails closed for authenticated non-members.
--   5. get_publish_bundle exposes the post creator and workspace owner so the
--      worker can recheck membership before publishing a queued post.

create or replace function public.revoke_removed_member_credentials()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'active' then
    if not exists (
      select 1 from public.workspaces w
       where w.id = old.workspace_id and w.owner_id = old.user_id
    ) then
      update public.workspace_api_keys
         set revoked_at = coalesce(revoked_at, now())
       where workspace_id = old.workspace_id
         and created_by = old.user_id
         and revoked_at is null;
      delete from public.oauth_grants
       where workspace_id = old.workspace_id
         and user_id = old.user_id;
      delete from public.oauth_codes
       where workspace_id = old.workspace_id
         and user_id = old.user_id;
    end if;
  end if;
  return null;
end $$;

revoke all on function public.revoke_removed_member_credentials() from public, anon, authenticated;

drop trigger if exists workspace_members_revoke_credentials_upd on public.workspace_members;
create trigger workspace_members_revoke_credentials_upd
  after update of status on public.workspace_members
  for each row
  when (old.status = 'active' and new.status <> 'active')
  execute function public.revoke_removed_member_credentials();

drop trigger if exists workspace_members_revoke_credentials_del on public.workspace_members;
create trigger workspace_members_revoke_credentials_del
  after delete on public.workspace_members
  for each row
  when (old.status = 'active')
  execute function public.revoke_removed_member_credentials();

-- Clean up credentials of people already removed (re-running is safe).
with stale as (
  select m.workspace_id, m.user_id
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
   where m.status <> 'active'
     and m.user_id <> w.owner_id
     and not exists (
       select 1 from public.workspace_members a
        where a.workspace_id = m.workspace_id
          and a.user_id = m.user_id
          and a.status = 'active'
     )
)
update public.workspace_api_keys k
   set revoked_at = coalesce(k.revoked_at, now())
  from stale s
 where k.workspace_id = s.workspace_id
   and k.created_by = s.user_id
   and k.revoked_at is null;

with stale as (
  select m.workspace_id, m.user_id
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
   where m.status <> 'active'
     and m.user_id <> w.owner_id
     and not exists (
       select 1 from public.workspace_members a
        where a.workspace_id = m.workspace_id
          and a.user_id = m.user_id
          and a.status = 'active'
     )
)
delete from public.oauth_grants g
 using stale s
 where g.workspace_id = s.workspace_id and g.user_id = s.user_id;

with stale as (
  select m.workspace_id, m.user_id
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
   where m.status <> 'active'
     and m.user_id <> w.owner_id
     and not exists (
       select 1 from public.workspace_members a
        where a.workspace_id = m.workspace_id
          and a.user_id = m.user_id
          and a.status = 'active'
     )
)
delete from public.oauth_codes c
 using stale s
 where c.workspace_id = s.workspace_id and c.user_id = s.user_id;

-- Non-members get [] (no channels), not NULL (unlimited).
create or replace function public.member_channel_limit(p_user uuid, p_workspace uuid)
returns uuid[]
language sql stable security definer set search_path = public as $$
  select case
    when exists (
      select 1 from public.workspace_members m
       where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active'
         and (m.role in ('owner', 'admin') or coalesce(m.all_channels, false))
    ) or exists (
      select 1 from public.workspaces w
       where w.id = p_workspace and w.owner_id = p_user
    )
    then null::uuid[]
    when not exists (
      select 1 from public.workspace_members m
       where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active'
    )
    then array[]::uuid[]
    else array(
      select c.id from public.connected_channels c
       where c.workspace_id = p_workspace
         and c.id in (select public.member_channel_ids(p_user))
    )
  end;
$$;

-- Signed-in non-members fail closed to approval instead of looking like owners.
create or replace function public.post_needs_approval(p_workspace uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and not exists (
       select 1 from public.workspaces w
        where w.id = p_workspace and w.owner_id = auth.uid()
     )
     and not exists (
       select 1 from public.workspace_members m
        where m.workspace_id = p_workspace
          and m.user_id = auth.uid()
          and m.status = 'active'
          and m.role in ('owner', 'admin')
     );
$$;

revoke all on function public.post_needs_approval(uuid) from public, anon, authenticated;

-- The worker rechecks the post creator's membership before publishing.
create or replace function public.get_publish_bundle(target_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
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
      'id', p.id, 'title', p.title, 'body', p.body, 'workspace_id', p.workspace_id,
      'created_by', p.created_by
    ),
    'workspace', jsonb_build_object(
      'owner_id', w.owner_id, 'is_payg', w.is_payg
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
      'instance_url', cc.instance_url, 'metadata', cc.metadata,
      'oauth_app_id', cc.oauth_app_id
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
  join workspaces w on w.id = p.workspace_id
  join connected_channels cc on cc.id = pt.channel_id
  left join channel_tokens ct on ct.channel_id = cc.id
  where pt.id = target_id;
  return out;
end $$;

revoke all on function public.get_publish_bundle(uuid) from public, anon, authenticated;
grant execute on function public.get_publish_bundle(uuid) to service_role;
grant execute on function public.member_channel_limit(uuid, uuid) to service_role;
