-- P327 · First-post steps in the connect funnel.
--
-- These kinds show where people stop on /start/post: opened, AI wrote it,
-- sent, refused, moved to Create, went to connect another account, skipped.
--
-- provider is 'first_post' for all of them; the detail holds networks or an
-- error message, never the post's text.

begin;

alter table public.connect_events drop constraint if exists connect_events_kind_check;
alter table public.connect_events add constraint connect_events_kind_check
  check (kind in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok', 'setup_view', 'setup_go', 'setup_skip',
    'post_view', 'post_write', 'post_send', 'post_error', 'post_create', 'post_connect', 'post_skip'));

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
  if p_kind not in ('start', 'blocked', 'cancel', 'error', 'pick', 'ok', 'setup_view', 'setup_go', 'setup_skip',
    'post_view', 'post_write', 'post_send', 'post_error', 'post_create', 'post_connect', 'post_skip') then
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
