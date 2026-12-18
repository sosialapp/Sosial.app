-- P270 (self-hosted) · Flags the shared code reads.
--
-- The hosted service also runs a separate, paid, usage-based API product.
-- Its tables and functions are not part of the open-source release. The app,
-- worker and database functions still read a few of its flags, so they exist
-- here and always keep their defaults: every workspace, post and API key is a
-- normal Sosial one.

alter table public.workspaces add column if not exists is_payg boolean not null default false;
alter table public.posts add column if not exists api_payg boolean not null default false;
alter table public.workspace_api_keys add column if not exists billing_mode text not null default 'plan';
do $$ begin
  alter table public.workspace_api_keys add constraint workspace_api_keys_billing_mode_check check (billing_mode = 'plan');
exception when duplicate_object then null; end $$;
-- Channels always use your own OAuth apps from the environment.
alter table public.connected_channels add column if not exists oauth_app_id uuid;
alter table public.connected_channels add column if not exists api_profile_id uuid;

-- X comments and DMs follow the instance-wide X inbox switch (p207).
create or replace function public.x_inbox_enabled_for_workspace(p_workspace uuid)
returns boolean
language sql
stable security definer
set search_path to 'public', 'private'
as $$
  select public.x_inbox_enabled();
$$;
revoke all on function public.x_inbox_enabled_for_workspace(uuid) from public, anon, authenticated;
grant execute on function public.x_inbox_enabled_for_workspace(uuid) to service_role;
