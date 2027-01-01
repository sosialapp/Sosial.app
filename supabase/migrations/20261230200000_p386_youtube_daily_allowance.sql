-- p386: YouTube background reads stay well inside the daily allowance.
--
-- YouTube gives the whole project 10,000 units a day. Comment checks every 5 to
-- 15 minutes and stats every 15 minutes wanted about 16,000 for 37 channels, so
-- it ran out every evening (UTC) and nobody could connect a channel until 08:00
-- UTC. Comments: every 15 minutes when watched, else hourly. Followers and post
-- stats: every 3 hours, like X and Pinterest. The worker also stops these reads
-- at 70% of the day (apps/worker/src/youtubeQuota.ts).
--
-- Run as supabase_admin (it owns these functions). Safe to run twice.

begin;

create or replace function public.analytics_interval_minutes(p_provider text, p_full boolean)
returns integer
language sql
immutable
as $function$
  select case
    when p_full then case p_provider
      when 'facebook' then 15
      when 'threads' then 15
      when 'bluesky' then 15
      when 'mastodon' then 15
      when 'tiktok' then 15
      when 'tiktok_business' then 15
      when 'instagram' then 30
      when 'linkedin' then 30
      when 'x' then 180
      when 'pinterest' then 180
      when 'youtube' then 180
      else 60
    end
    else case p_provider when 'pinterest' then 60 when 'youtube' then 180 else 15 end
  end
$function$;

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
        -- p386: YouTube has one daily allowance for all customers together.
        -- Every 15 minutes while someone uses the inbox or replies are
        -- automatic, otherwise hourly. A refresh in the app still reads now.
        when c.provider = 'youtube' then
          case
            when w.inbox_active_at > now() - interval '2 hours'
              or exists (
                select 1 from public.auto_reply_rules r
                left join public.auto_reply_settings s on s.workspace_id = r.workspace_id
                where r.workspace_id = c.workspace_id and r.enabled
                  and r.scope in ('comments', 'both')
                  and (r.channel_id is null or r.channel_id = c.id)
                  and coalesce(s.paused, false) = false
              )
              or exists (
                select 1 from public.ai_reply_settings a
                where a.workspace_id = c.workspace_id and a.enabled and a.mode = 'auto'
              )
              then (cyc + public.sync_slot(c.id)) % 3 = 0
            else (cyc + public.sync_slot(c.id)) % 12 = 0
          end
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

commit;
