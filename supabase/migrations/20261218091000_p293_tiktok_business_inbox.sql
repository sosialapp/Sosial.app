-- P293 - TikTok Business inbox, comments, refresh and alerts.
begin;

create or replace function public.enqueue_unified_sync()
returns void
language plpgsql
security definer
set search_path to public as $$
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
      or (c.provider = 'x' and (x_on or coalesce(w.is_payg, false)))
    )
    and (
      case
        when c.provider = 'telegram'
          then (cyc + public.sync_slot(c.id)) % 6 = 0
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
$$;

create or replace function public.enqueue_unified_sync_on_demand(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path to public as $$
declare
  x_on boolean := public.x_inbox_enabled();
begin
  update public.workspaces
     set inbox_active_at = now()
   where id = p_workspace
     and (inbox_active_at is null or inbox_active_at < now() - interval '1 minute');

  update public.job_queue j
     set run_at = now(),
         payload = j.payload || jsonb_build_object('on_demand', true, 'workspace_id', p_workspace)
    from public.connected_channels c
   where c.workspace_id = p_workspace
     and j.payload->>'channel_id' = c.id::text
     and j.kind in ('sync_inbox', 'sync_comments')
     and j.status = 'queued'
     and j.run_at > now();

  insert into public.job_queue (kind, payload, run_at, idempotency_key)
  select k.kind,
         jsonb_build_object('channel_id', c.id, 'on_demand', true, 'workspace_id', p_workspace),
         now(),
         k.kind::text || ':od:' || c.id::text || ':' || to_char(clock_timestamp(), 'YYYY-MM-DD-HH24-MI-SS')
  from public.connected_channels c
  join public.workspaces w on w.id = c.workspace_id
  cross join (values ('sync_inbox'), ('sync_comments')) as k(kind)
  where c.workspace_id = p_workspace
    and c.status = 'connected'
    and (
      (k.kind = 'sync_comments' and c.provider in (
        'facebook','instagram','mastodon','bluesky','threads','youtube','linkedin',
        'telegram','vk','wordpress','hashnode','devto','gmb','tiktok_business'))
      or (k.kind = 'sync_inbox' and c.provider in (
        'facebook','instagram','mastodon','bluesky','telegram','vk','tiktok_business'))
      or (c.provider = 'x' and (x_on or coalesce(w.is_payg, false)))
    )
    and not exists (
      select 1 from public.job_queue j
      where j.kind = k.kind
        and j.payload->>'channel_id' = c.id::text
        and (
          j.status in ('queued','running')
          or (j.status = 'dead' and j.updated_at > now() - interval '10 minutes')
        )
    )
  on conflict (idempotency_key) do nothing;
end;
$$;

revoke all on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
from public, anon, authenticated;
grant execute on function
  public.enqueue_unified_sync(),
  public.enqueue_unified_sync_on_demand(uuid)
to service_role;

create or replace function public.enqueue_expiring_tokens()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  six_hour text := to_char(now(), 'YYYYMMDD') || '-' || (extract(hour from now())::int / 6)::text;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'refresh_token',
         jsonb_build_object('channel_id', cc.id),
         now(),
         case
           when cc.status = 'expired' then 'refresh_token:' || cc.id::text || ':heal:' || six_hour
           when cc.provider in ('instagram', 'facebook')
             then 'refresh_token:' || cc.id::text || ':meta:' || six_hour
           else 'refresh_token:' || cc.id::text || ':' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24')
         end
  from connected_channels cc
  join channel_tokens ct on ct.channel_id = cc.id
  where (
      cc.status in ('connected', 'inactive')
      and (
        (
          cc.provider in ('tiktok', 'tiktok_business', 'x', 'linkedin', 'pinterest', 'youtube', 'bluesky', 'gmb')
          and ct.expires_at is not null
          and ct.expires_at <= now() + interval '60 minutes'
        )
        or (
          cc.provider = 'threads'
          and (ct.expires_at is null or ct.expires_at <= now() + interval '15 days')
        )
        or (
          cc.provider in ('instagram', 'facebook')
          and ct.access_token_secret_id is not null
        )
      )
    )
    or (
      cc.status = 'expired'
      and (
        (
          cc.provider in ('tiktok', 'tiktok_business', 'x', 'linkedin', 'pinterest', 'youtube', 'gmb')
          and ct.refresh_token_secret_id is not null
        )
        or (
          cc.provider in ('threads', 'bluesky', 'mastodon')
          and ct.access_token_secret_id is not null
        )
        or (
          cc.provider in ('instagram', 'facebook')
          and ct.access_token_secret_id is not null
        )
      )
    )
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.enqueue_expiring_tokens() from public;
grant execute on function public.enqueue_expiring_tokens() to service_role;

create or replace function public.analytics_interval_minutes(p_provider text, p_full boolean)
returns integer
language sql
immutable
as $$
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
      else 60
    end
    else case p_provider when 'pinterest' then 60 else 15 end
  end
$$;

create or replace function public.channel_alerts_due()
returns table (channel_id uuid, workspace_id uuid, provider text, display_name text, kind text, ref_at timestamptz, reason text)
language sql
stable
security definer
set search_path = public
as $$
  with logins as (
    select c.id, c.workspace_id, c.provider, c.display_name,
           coalesce(
             t.refresh_expires_at,
             case when t.refresh_token_secret_id is null and c.provider in ('linkedin', 'pinterest', 'tiktok', 'tiktok_business', 'x', 'youtube')
                  then t.expires_at end
           ) as reconnect_by
      from public.connected_channels c
      join public.channel_tokens t on t.channel_id = c.id
     where c.status = 'connected'
  ), expiring as (
    select l.id, l.workspace_id, l.provider, l.display_name,
           case when l.reconnect_by <= now() + interval '1 day' then 'expiring_1d' else 'expiring_7d' end as kind,
           l.reconnect_by as ref_at, null::text as reason
      from logins l
     where l.reconnect_by > now() and l.reconnect_by <= now() + interval '7 days'
  ), dead as (
    select c.id, c.workspace_id, c.provider, c.display_name, 'dead_email'::text,
           coalesce(c.dead_since, c.updated_at) as ref_at, c.last_error
      from public.connected_channels c
     where c.status = 'expired'
       and coalesce(c.dead_since, c.updated_at) < now() - interval '12 hours'
       and coalesce(c.dead_since, c.updated_at) > now() - interval '14 days'
  )
  select x.* from (select * from expiring union all select * from dead) x
   where not exists (
     select 1 from public.channel_alerts_sent s
      where s.channel_id = x.id and s.kind = x.kind and s.ref_at = x.ref_at
   );
$$;

revoke all on function public.channel_alerts_due() from public, anon, authenticated;
grant execute on function public.channel_alerts_due() to service_role;

commit;
notify pgrst, 'reload schema';
