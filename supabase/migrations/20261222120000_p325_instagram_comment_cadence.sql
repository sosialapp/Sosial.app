-- p325: a DM no longer slows down Instagram comment checks.
--
-- Any webhook used to put an account on the 30-minute safety net (p233), so a
-- DM webhook slowed its comments too, even with an auto-reply rule on. Many
-- Instagram accounts get DM webhooks but few or no comment webhooks, and
-- their comments then waited up to an hour or more.
--
-- Instagram comments only (DMs and every other platform keep their schedule):
--   * a live comment rule on this account: every 5 minutes;
--   * a comment webhook in the last 24 hours: every 30 minutes;
--   * someone in the inbox, or automatic AI replies: every 5 minutes;
--   * otherwise every 15 minutes.

begin;

alter table public.connected_channels
  add column if not exists last_comment_webhook_at timestamptz;

create or replace function public.note_channel_webhook()
returns trigger
language plpgsql
security definer
set search_path to public as $$
declare
  v_comment boolean := new.idempotency_key like 'wh:sync_comments:%';
begin
  update public.connected_channels
     set last_webhook_at = now(),
         last_comment_webhook_at = case when v_comment then now() else last_comment_webhook_at end
   where id::text = new.payload->>'channel_id'
     and (last_webhook_at is null or last_webhook_at < now() - interval '1 minute'
          or (v_comment and (last_comment_webhook_at is null
                             or last_comment_webhook_at < now() - interval '1 minute')));
  return new;
end;
$$;

-- Accounts whose comment webhooks already work keep their schedule.
update public.connected_channels c
   set last_comment_webhook_at = j.at
  from (select payload->>'channel_id' as channel_id, max(created_at) as at
          from public.job_queue
         where idempotency_key like 'wh:sync_comments:%'
           and created_at > now() - interval '24 hours'
         group by 1) j
 where c.id::text = j.channel_id
   and c.last_comment_webhook_at is null;

CREATE OR REPLACE FUNCTION public.enqueue_unified_sync()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  x_on boolean := public.x_inbox_enabled();
  cyc bigint := floor(extract(epoch from now()) / 300)::bigint;
begin
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id),
         now() + make_interval(secs => public.sync_slot(c.id)),
         k.kind::text || ':' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD-HH24-MI')
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb','tiktok_business'))
      or (k.kind = 'sync_inbox' and c.provider in (
        'facebook','instagram','mastodon','bluesky','telegram','vk','tiktok_business'))
      or (c.provider = 'x' and x_on)
    )
    and (
      case
        when c.provider = 'telegram'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        -- p325: Instagram comments. A rule on this account always gets every 5
        -- minutes; only comment webhooks earn the 30-minute safety net.
        when k.kind = 'sync_comments' and c.provider = 'instagram' then
          case
            when exists (
              select 1 from public.auto_reply_rules r
              left join public.auto_reply_settings s on s.workspace_id = r.workspace_id
              where r.workspace_id = c.workspace_id and r.enabled
                and r.scope in ('comments', 'both')
                and (r.channel_id is null or r.channel_id = c.id)
                and coalesce(s.paused, false) = false
            ) then true
            when c.last_comment_webhook_at > now() - interval '24 hours'
              then (cyc + public.sync_slot(c.id)) % 6 = 0
            when w.inbox_active_at > now() - interval '2 hours'
              or exists (
                select 1 from public.ai_reply_settings a
                where a.workspace_id = c.workspace_id and a.enabled and a.mode = 'auto'
              )
              then true
            else (cyc + public.sync_slot(c.id)) % 3 = 0
          end
        when c.provider in ('facebook','instagram','vk') and c.last_webhook_at > now() - interval '24 hours'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
        when w.inbox_active_at > now() - interval '2 hours'
          or exists (
            select 1 from public.auto_reply_rules r
            left join public.auto_reply_settings s on s.workspace_id = r.workspace_id
            where r.workspace_id = c.workspace_id and r.enabled and coalesce(s.paused, false) = false
          )
          or exists (
            select 1 from public.ai_reply_settings a
            where a.workspace_id = c.workspace_id and a.enabled and a.mode = 'auto'
          )
          then true
        else (cyc + public.sync_slot(c.id)) % 3 = 0
      end
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '1 hour')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$function$;

revoke all on function public.enqueue_unified_sync(), public.note_channel_webhook()
  from public, anon, authenticated;
grant execute on function public.enqueue_unified_sync(), public.note_channel_webhook()
  to service_role;

commit;
