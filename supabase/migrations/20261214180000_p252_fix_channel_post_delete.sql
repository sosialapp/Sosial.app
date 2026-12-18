-- P252 · Fix "Delete on <network>" on the Posts page.
--
-- workspace_role() returns the team_role enum, so p248's
-- coalesce(workspace_role(...), '') tried to turn '' into a team_role and
-- failed on every call, for owners too. Compare as text instead.

create or replace function public.request_channel_post_delete(p_post uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ws uuid;
  v_deleted timestamptz;
begin
  select workspace_id, deleted_at into v_ws, v_deleted from public.channel_posts where id = p_post;
  if v_ws is null then raise exception 'not_found'; end if;
  if coalesce(public.workspace_role(v_ws)::text, '') not in ('owner', 'admin') then
    raise exception 'forbidden';
  end if;
  if v_deleted is not null then return; end if;
  update public.channel_posts
     set delete_requested_at = now(), delete_error = null
   where id = p_post;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'delete_channel_post',
    jsonb_build_object('channel_post_id', p_post),
    now(),
    'delete_channel_post:' || p_post::text || ':' || extract(epoch from now())::bigint::text
  )
  on conflict (idempotency_key) do nothing;
end;
$$;

revoke all on function public.request_channel_post_delete(uuid) from public, anon;
grant execute on function public.request_channel_post_delete(uuid) to authenticated, service_role;
