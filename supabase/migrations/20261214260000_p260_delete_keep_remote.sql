-- P260 · Delete a post from Sosial only, leaving it live on the networks.
--
-- Until now every posts delete also deleted the sent copies on the networks
-- (p88 trigger). The post card now asks which one the user wants:
--   Delete from Sosial only      → delete_post_keep_remote(post)
--   Delete from <networks> too   → a plain delete, as before (p88 runs)
--
-- delete_post_keep_remote runs as the caller (RLS decides who may delete,
-- same as a plain delete) and sets a transaction-local flag the p88 snapshot
-- trigger reads, so no delete_post_target job is queued. The post's
-- channel_posts rows lose their post_target_id (on delete set null) and show
-- up as direct posts from then on, which is what they now are.

begin;

create or replace function public.enqueue_remote_deletes_on_post_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Delete from Sosial only (p260): leave the network copies alone.
  if coalesce(current_setting('sosial.keep_remote', true), '') = 'on' then
    return old;
  end if;
  if to_regclass('pg_temp._post_targets_snapshot') is null then
    create temp table _post_targets_snapshot (
      post_target_id uuid not null
    ) on commit drop;
  end if;
  insert into _post_targets_snapshot (post_target_id)
  select id from public.post_targets
  where post_id = old.id and remote_id is not null and remote_id <> '';
  return old;
end;
$$;

create or replace function public.delete_post_keep_remote(p_post uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  n integer;
begin
  perform set_config('sosial.keep_remote', 'on', true);
  delete from public.posts where id = p_post;
  get diagnostics n = row_count;
  perform set_config('sosial.keep_remote', '', true);
  if n = 0 then
    raise exception 'Delete was blocked (permissions). Reload the page and try again.';
  end if;
  return n;
end;
$$;

revoke all on function public.delete_post_keep_remote(uuid) from public, anon;
grant execute on function public.delete_post_keep_remote(uuid) to authenticated;

commit;
