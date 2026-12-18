-- P283 - Standalone PAYG developer accounts.
--
-- PAYG is its own developer product, not attached to a Sosial workspace.
-- Each developer user gets one payg_accounts row and one hidden workspace
-- (workspaces.is_payg = true). The hidden workspace owns only PAYG data:
-- wallet, ledger, keys, profiles, connections, connected accounts, posts,
-- media and comments/DMs. It is not a membership workspace, so it never
-- appears in the Sosial app workspace switcher or lists.
begin;

alter table public.workspaces
  add column if not exists is_payg boolean not null default false;

create table if not exists public.payg_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null unique references auth.users (id) on delete cascade,
  workspace_id uuid not null unique references public.workspaces (id) on delete cascade,
  name text not null default 'Developer',
  created_at timestamptz not null default now()
);
alter table public.payg_accounts enable row level security;
revoke all on public.payg_accounts from public, anon, authenticated;
grant select, insert, update, delete on public.payg_accounts to service_role;

-- Profile metadata for the Zernio-style PAYG profiles.
alter table public.api_profiles
  add column if not exists color text,
  add column if not exists timezone text,
  add column if not exists content_retention text not null default 'none';
alter table public.api_profiles
  drop constraint if exists api_profiles_content_retention_check;
alter table public.api_profiles
  add constraint api_profiles_content_retention_check
  check (content_retention in ('standard', 'none'));

-- Hidden PAYG workspaces do not count toward the owner's workspace limit.
create or replace function public.enforce_workspace_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_limit integer;
  v_count integer;
begin
  if new.is_payg then return new; end if;
  select workspaces into v_limit
    from public.plan_limits where plan = public.owner_plan(new.owner_id);
  if v_limit is null then return new; end if;
  select count(*) into v_count
    from public.workspaces
   where owner_id = new.owner_id
     and is_payg = false;
  if v_count >= v_limit then
    raise exception 'WORKSPACE_LIMIT: Your plan allows % workspace%. Upgrade to create more.',
      v_limit, case when v_limit = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return new;
end $$;

-- PAYG workspaces behave as fully enabled internal workspaces for the worker,
-- limits and publish pipeline. No subscription plan is exposed on the API.
create or replace function public.workspace_plan(p_workspace_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public'
as $$
  select case
    when exists (select 1 from public.payg_accounts where workspace_id = p_workspace_id)
      then 'ultimate'
    else public.owner_plan((select owner_id from public.workspaces where id = p_workspace_id))
  end;
$$;

-- Move existing PAYG billing/data out of Sosial workspaces into hidden PAYG
-- workspaces, one per owner, so the current test wallet and keys keep working.
do $$
declare
  rec record;
  v_ws uuid;
  v_old uuid[];
begin
  for rec in
    select distinct w.owner_id
      from public.workspaces w
     where exists (
             select 1 from public.workspace_api_keys k
              where k.workspace_id = w.id and k.billing_mode = 'payg'
           )
        or exists (select 1 from public.api_wallets aw where aw.workspace_id = w.id)
        or exists (select 1 from public.api_topups t where t.workspace_id = w.id)
  loop
    if exists (select 1 from public.payg_accounts where owner_user_id = rec.owner_id) then
      continue;
    end if;
    v_old := array(
      select id from public.workspaces
       where owner_id = rec.owner_id and is_payg = false
    );
    insert into public.workspaces (name, owner_id, is_payg)
    values ('PAYG Developer', rec.owner_id, true)
    returning id into v_ws;
    insert into public.payg_accounts (owner_user_id, workspace_id, name)
    values (rec.owner_id, v_ws, 'Developer');

    update public.workspace_api_keys set workspace_id = v_ws
     where billing_mode = 'payg' and workspace_id = any(v_old);
    update public.api_wallets set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_ledger_entries set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_topups set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_oauth_apps set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_profiles set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_connect_sessions set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.api_temp_media set workspace_id = v_ws
     where workspace_id = any(v_old);
    update public.connected_channels set workspace_id = v_ws
     where workspace_id = any(v_old)
       and (api_profile_id is not null or oauth_app_id is not null);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
