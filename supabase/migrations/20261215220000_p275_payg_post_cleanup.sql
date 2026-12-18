-- P275 - PAYG posts scrub content and media after every target finishes.
begin;

alter table public.posts add column if not exists api_payg boolean not null default false;

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target','refresh_token','snapshot_analytics','cleanup_media','send_invite','sync_avatars','send_push','delete_post_target','sync_inbox','sync_comments','send_message','reply_comment','meta_subscribe','moderate_comment','auto_reply','push_user','learn_bank','sync_channel_posts','delete_channel_post','send_private_reply','start_conversation','sync_mentions','zap_daily','cleanup_payg_post'
]));

create or replace function public.enqueue_payg_post_cleanup()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_payg boolean; v_pending integer;
begin
  if new.status not in ('sent','failed','skipped','canceled') then return new; end if;
  select api_payg into v_payg from public.posts where id = new.post_id;
  if not coalesce(v_payg, false) then return new; end if;
  select count(*) into v_pending from public.post_targets where post_id = new.post_id and status in ('pending','needs_approval','queued','publishing');
  if v_pending > 0 then return new; end if;
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values ('cleanup_payg_post', jsonb_build_object('post_id', new.post_id), now(), 'cleanup_payg_post:' || new.post_id::text)
  on conflict (idempotency_key) do nothing;
  return new;
end $$;

drop trigger if exists post_targets_payg_cleanup on public.post_targets;
create trigger post_targets_payg_cleanup
  after update of status on public.post_targets
  for each row execute function public.enqueue_payg_post_cleanup();

commit;
notify pgrst, 'reload schema';
