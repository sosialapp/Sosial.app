-- p385: LinkedIn, Pinterest and Threads logins are checked every 6 hours.
-- They last 30 to 60 days and were only looked at near their end, so a login
-- the person or the network ended early kept showing as connected until a post
-- failed. Same as p293, plus that check (job key ':live:'). The worker decides
-- what the answer means (apps/worker/src/loginCheck.ts), so release it first.
-- Safe to run twice.
create or replace function public.enqueue_expiring_tokens()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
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
           when (cc.provider in ('linkedin', 'pinterest') and coalesce(ct.expires_at > now() + interval '60 minutes', true))
             or (cc.provider = 'threads' and ct.expires_at > now() + interval '15 days')
             then 'refresh_token:' || cc.id::text || ':live:' || six_hour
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
          cc.provider in ('instagram', 'facebook', 'linkedin', 'pinterest', 'threads')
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
end $function$;
