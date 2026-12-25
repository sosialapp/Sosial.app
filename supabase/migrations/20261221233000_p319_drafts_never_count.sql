-- P319: drafts and failed posts do not use up the scheduled-post limit.
--
-- The pricing page says "Drafts never count", but the trigger counted every
-- target that was not sent or skipped. A free user with six drafts could
-- schedule only four posts on that channel, and failed posts took a slot for
-- good. Now only posts that are waiting to go out count (queued, publishing,
-- waiting for approval).
--
-- The check used to run on INSERT only, so with drafts free it must also run
-- when a draft, failed or skipped target is put in the queue.
begin;

create or replace function public.enforce_scheduled_post_limit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_limit integer;
  v_count integer;
  v_ws uuid;
begin
  if new.status not in ('queued', 'publishing', 'needs_approval') then return new; end if;
  -- Already holding its slot: approving, publishing or moving it is free.
  if tg_op = 'UPDATE' and old.status in ('queued', 'publishing', 'needs_approval')
     and old.channel_id = new.channel_id then
    return new;
  end if;
  select workspace_id into v_ws from public.posts where id = new.post_id;
  v_limit := public.workspace_limit(v_ws, 'scheduled_posts_per_channel')::integer;
  if v_limit is null then return new; end if;
  select count(*) into v_count
    from public.post_targets
    where channel_id = new.channel_id
      -- This post's own row: saving an edit upserts, so new.id may be fresh.
      and post_id <> new.post_id
      and status in ('queued', 'publishing', 'needs_approval');
  if v_count >= v_limit then
    raise exception 'POST_LIMIT: This channel already has % scheduled posts, your plan''s limit. Publish or remove one, or upgrade.',
      v_limit
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists post_targets_limit on public.post_targets;
create trigger post_targets_limit
  before insert or update of status, channel_id on public.post_targets
  for each row execute function public.enforce_scheduled_post_limit();

commit;
