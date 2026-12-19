-- P307 - TikTok Business publishes (video.publish via TikTok API for Business).
-- Same daily and hourly caps as the developer-lane TikTok provider.
insert into public.provider_daily_limits (provider, max_per_24h, max_per_hour)
values ('tiktok_business', 25, 25)
on conflict (provider) do update
  set max_per_24h = excluded.max_per_24h,
      max_per_hour = excluded.max_per_hour;
