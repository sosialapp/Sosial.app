-- p244 · Channel connect funnel: every attempt, refusal, error and success.
--
-- Until now a failed connect showed its message to the user once and left no
-- trace, so "signed up but never connected a channel" could not be split into
-- "never tried" and "tried and failed". One row per step:
--
--   start    the web start route sent the user to the network's consent page
--   blocked  Sosial refused before leaving (channel cap, paid-only network,
--            network not configured, not allowed in this team)
--   cancel   the user said no on the network's consent page
--   error    the network or Sosial failed (detail holds the message shown)
--   pick     Facebook / Google Business: signed in, now choosing a Page
--   ok       a channel was saved (new, or a reconnect with a fresh token);
--            a phone re-sending a token the server already holds is not logged
--
-- Written only through log_connect_event(), which takes the user from the
-- caller's JWT (never from the body). Read by the funnel report as service
-- role; users never read it.

begin;

create table if not exists public.connect_events (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  provider text not null check (char_length(provider) <= 30),
  kind text not null check (kind in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok')),
  detail text check (detail is null or char_length(detail) <= 300),
  -- supabase-js names its runtime: node = the web server, react-native = the
  -- phone app, web = a browser calling directly.
  client text check (client is null or char_length(client) <= 40),
  created_at timestamptz not null default now()
);

create index if not exists connect_events_user_idx on public.connect_events (user_id, created_at);
create index if not exists connect_events_created_idx on public.connect_events (created_at);

alter table public.connect_events enable row level security;
-- No policies: written by log_connect_event(), read by the service role.

create or replace function public.log_connect_event(
  p_provider text,
  p_kind text,
  p_detail text default null,
  p_workspace_id uuid default null,
  p_client text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then return; end if;
  if p_kind not in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok') then return; end if;
  -- A runaway client must not fill the table: 120 rows an hour per user is
  -- far above any real connect session.
  if (select count(*) from public.connect_events
      where user_id = v_user and created_at > now() - interval '1 hour') >= 120 then
    return;
  end if;
  insert into public.connect_events (user_id, workspace_id, provider, kind, detail, client)
  values (
    v_user,
    case when p_workspace_id is not null
              and exists (select 1 from public.workspaces where id = p_workspace_id)
         then p_workspace_id end,
    left(coalesce(nullif(p_provider, ''), '?'), 30),
    p_kind,
    left(p_detail, 300),
    left(p_client, 40)
  );
end;
$$;

revoke all on function public.log_connect_event(text, text, text, uuid, text) from public, anon;
grant execute on function public.log_connect_event(text, text, text, uuid, text) to authenticated, service_role;

commit;

-- The web app and edge functions call the new function over PostgREST.
notify pgrst, 'reload schema';
