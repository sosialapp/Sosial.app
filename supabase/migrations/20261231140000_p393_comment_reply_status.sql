-- P393: comment reply tracking.
--
-- comments gains the state of a reply (sending, sent, failed), and
-- enqueue_reply_comment returns the job id and marks the comment as sending.

alter table public.comments
  add column if not exists reply_status text not null default 'none',
  add column if not exists reply_requested_at timestamptz,
  add column if not exists reply_sent_at timestamptz,
  add column if not exists reply_external_id text,
  add column if not exists reply_error text,
  add column if not exists reply_job_id bigint;

drop function if exists public.enqueue_reply_comment(uuid, uuid, text, boolean);
create or replace function public.enqueue_reply_comment(
  p_channel uuid,
  p_comment uuid,
  p_text text,
  p_api_payg boolean default false
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ws uuid;
  v_job bigint;
begin
  if p_text is null or length(btrim(p_text)) = 0 or length(btrim(p_text)) > 2000 then
    raise exception 'invalid_message';
  end if;
  select workspace_id into v_ws from public.connected_channels where id = p_channel;
  if v_ws is null then
    raise exception 'channel_not_connected';
  end if;
  perform public.social_action_check(v_ws, p_channel, 'social_comment_reply', 'comment replies', 60, 600);
  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  values (
    'reply_comment',
    jsonb_build_object(
      'channel_id', p_channel,
      'comment_id', p_comment,
      'text', btrim(p_text),
      'api_payg', coalesce(p_api_payg, false)
    ),
    now(),
    'reply_comment:' || gen_random_uuid()::text
  )
  returning id into v_job;
  update public.comments
     set reply_status = 'sending',
         reply_requested_at = now(),
         reply_sent_at = null,
         reply_external_id = null,
         reply_error = null,
         reply_job_id = v_job
   where id = p_comment;
  return v_job;
end $$;
revoke all on function public.enqueue_reply_comment(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.enqueue_reply_comment(uuid, uuid, text, boolean) to service_role;

create or replace function public.enqueue_unified_sync()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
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
