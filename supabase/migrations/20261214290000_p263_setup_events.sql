-- P263 · Setup steps in the connect funnel.
--
-- p244 logs every connect attempt, which showed that most new users who never
-- connect a channel never even TRY: they stop before pressing Connect. These
-- kinds show where:
--
--   setup_view  the first-run channel step was shown
--               (web /start, phone app's "Connect your first account" card)
--   setup_go    the user went on to connect (detail: the networks picked)
--   setup_skip  the user skipped it
--
-- provider is 'setup' for all three. Funnel report section 15e reads them;
-- sections 15 to 15c leave them out so "tried to connect" still means a real
-- attempt.

begin;

alter table public.connect_events drop constraint if exists connect_events_kind_check;
alter table public.connect_events add constraint connect_events_kind_check
  check (kind in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok', 'setup_view', 'setup_go', 'setup_skip'));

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
  if p_kind not in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok', 'setup_view', 'setup_go', 'setup_skip') then
    return;
  end if;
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

notify pgrst, 'reload schema';
