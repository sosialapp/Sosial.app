-- P338: new limits per plan (only used with paid plans on).
--
--   Auto-replies a day: Solo 1,000 (was 5,000), Team 5,000, Business 15,000.
--   Auto-replies an hour: Business 1,500 (was 500). 500 an hour could never
--   add up to 15,000 a day.
--   Workspaces: Business 10 (was 6).
--   WhatsApp numbers: Free 0, Solo 1, Team 3, Business 10, Ultimate unlimited.
--   Nothing reads this yet; the WhatsApp connect step will.
--
-- People already on Solo keep 5,000 a day through a custom limit, which only
-- ever raises a limit (p296). Safe to run twice.

begin;

alter table public.plan_limits add column if not exists whatsapp_numbers integer;

update public.plan_limits set
  auto_reply_daily_cap = case plan when 'solo' then 1000 when 'business' then 15000 else auto_reply_daily_cap end,
  auto_reply_hourly_cap = case plan when 'business' then 1500 else auto_reply_hourly_cap end,
  workspaces = case plan when 'business' then 10 else workspaces end,
  whatsapp_numbers = case plan when 'free' then 0 when 'solo' then 1 when 'team' then 3 when 'business' then 10 end;

create or replace function public.plan_limit_for(p_plan text, p_key text)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select case p_key
    when 'channels' then pl.channels::bigint
    when 'scheduled_posts_per_channel' then pl.scheduled_posts_per_channel::bigint
    when 'ai_credits' then pl.ai_credits::bigint
    when 'users' then pl.users::bigint
    when 'workspaces' then pl.workspaces::bigint
    when 'storage_bytes' then pl.storage_bytes
    when 'api_keys' then pl.api_keys::bigint
    when 'zap_posts' then pl.zap_posts::bigint
    when 'zap_replies' then pl.zap_replies::bigint
    when 'zap_conversations' then pl.zap_conversations::bigint
    when 'zap_dms' then pl.zap_dms::bigint
    when 'x_credit_micros' then pl.x_credit_micros
    when 'auto_reply_daily_cap' then pl.auto_reply_daily_cap::bigint
    when 'auto_reply_hourly_cap' then pl.auto_reply_hourly_cap::bigint
    when 'whatsapp_numbers' then pl.whatsapp_numbers::bigint
  end
  from public.plan_limits pl
  where pl.plan = p_plan;
$$;

with kept as (
  insert into public.account_limit_overrides as o (user_id, auto_reply_daily_cap, note)
  select distinct w.owner_id, 5000, 'Kept 5,000 auto-replies a day from before 2026-12-25'
    from public.subscriptions s
    join public.workspaces w on w.id = s.workspace_id
   where s.plan = 'solo' and s.created_at < '2026-12-25'
     and public.owner_plan(w.owner_id) = 'solo'
  on conflict (user_id) do update set auto_reply_daily_cap = 5000, updated_at = now()
   where o.auto_reply_daily_cap is null
  returning o.*
)
insert into public.account_limit_override_events (user_id, action, new_values, note)
select user_id, 'set', to_jsonb(kept), 'p338: kept 5,000 auto-replies a day' from kept;

commit;
