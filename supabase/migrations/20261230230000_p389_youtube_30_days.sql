-- p389: YouTube data the way Google's API rules ask (Developer Policies III.E).
--
-- 1. Text from YouTube (comments, names, titles, pictures) is read again or
--    deleted within 30 days. enqueue_youtube_refresh() queues the reads (worker
--    youtubeRefresh.ts); youtube_data_cleanup() deletes what was not refreshed,
--    and everything of a channel that is no longer connected.
-- 2. YouTube numbers are never added to other networks' or to another YouTube
--    channel's, and never turned into a score of our own. Function bodies below
--    are the live ones (2026-12-30) with only that changed.
--
-- Safe to run twice.
begin;

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check CHECK ((kind = ANY (ARRAY['publish_target'::text, 'refresh_token'::text, 'snapshot_analytics'::text, 'cleanup_media'::text, 'send_invite'::text, 'sync_avatars'::text, 'send_push'::text, 'delete_post_target'::text, 'sync_inbox'::text, 'sync_comments'::text, 'send_message'::text, 'reply_comment'::text, 'meta_subscribe'::text, 'moderate_comment'::text, 'auto_reply'::text, 'push_user'::text, 'learn_bank'::text, 'sync_channel_posts'::text, 'delete_channel_post'::text, 'send_private_reply'::text, 'start_conversation'::text, 'sync_mentions'::text, 'zap_daily'::text, 'cleanup_payg_post'::text, 'deliver_webhook'::text, 'zap_report'::text, 'zap_chat_post'::text, 'sync_shop_orders'::text, 'cleanup_files'::text, 'whatsapp_media'::text, 'whatsapp_check'::text, 'whatsapp_campaign'::text, 'sync_crm_shop'::text, 'youtube_refresh'::text]))) NOT VALID;

create or replace function public.enqueue_youtube_refresh()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'youtube_refresh', jsonb_build_object('channel_id', c.id),
         now() + random() * interval '1 hour',
         'youtube_refresh:' || c.id::text || ':' || to_char(now(), 'YYYY-MM-DD')
    from connected_channels c
   where c.provider::text = 'youtube' and c.status in ('connected', 'inactive')
     and (exists (select 1 from comments x where x.channel_id = c.id and x.synced_at < now() - interval '20 days')
       or exists (select 1 from comment_posts x where x.channel_id = c.id and x.synced_at < now() - interval '20 days')
       or exists (select 1 from channel_posts x where x.channel_id = c.id and x.fetched_at < now() - interval '20 days'))
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.youtube_data_cleanup()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- 29 days, so a daily run never lets anything reach 30.
  v_old timestamptz := now() - interval '29 days';
  v_all uuid[];
  v_dead uuid[];
  v_comments integer;
  v_videos integer;
begin
  select coalesce(array_agg(id), '{}'),
         -- Disconnected here: gone within 7 days. A login that ended: within 30.
         coalesce(array_agg(id) filter (where status not in ('connected', 'inactive') and dead_since is not null
           and dead_since < case when status = 'revoked' then now() - interval '5 days' else now() - interval '28 days' end), '{}')
    into v_all, v_dead
    from connected_channels where provider::text = 'youtube';

  delete from comments where channel_id = any(v_all) and (channel_id = any(v_dead) or synced_at < v_old);
  get diagnostics v_comments = row_count;
  delete from comment_posts where channel_id = any(v_all) and (channel_id = any(v_dead) or synced_at < v_old);
  delete from channel_posts where channel_id = any(v_all) and (channel_id = any(v_dead) or fetched_at < v_old);
  get diagnostics v_videos = row_count;
  delete from platform_comments where channel_id = any(v_all) and (channel_id = any(v_dead) or fetched_at < v_old);

  -- Numbers may stay while the channel is connected and the video exists; one
  -- not read for this long has neither confirmed.
  delete from post_stats where channel_id = any(v_all) and (channel_id = any(v_dead) or fetched_at < v_old);
  delete from channel_stats where channel_id = any(v_all) and (channel_id = any(v_dead) or fetched_at < v_old);
  delete from channel_stats_history where channel_id = any(v_dead);

  -- Copies of a comment kept next to the answer. The answer itself is the customer's.
  update ai_reply_drafts set author_name = null, target_preview = null
   where channel_id = any(v_all) and (channel_id = any(v_dead) or created_at < v_old)
     and (author_name is not null or target_preview is not null);
  update auto_reply_events set target_preview = null
   where channel_id = any(v_all) and (channel_id = any(v_dead) or created_at < v_old) and target_preview is not null;
  update zap_actions set payload = payload - 'author_name' - 'target_preview'
   where channel_id = any(v_all) and (channel_id = any(v_dead) or created_at < v_old)
     and payload ?| array['author_name', 'target_preview'];
  delete from zap_preview_items where channel_id = any(v_all) and (channel_id = any(v_dead) or created_at < v_old);
  delete from zap_voice_examples
   where channel_id = any(v_all) and (channel_id = any(v_dead) or (source = 'caption' and created_at < v_old));
  update zap_voice_examples set asked = '' where channel_id = any(v_all) and created_at < v_old and asked <> '';
  update zap_reports set stats = stats - 'youtube' where created_at < v_old and stats ? 'youtube';

  -- The name and picture of a channel that is gone. Its id stays, so old posts
  -- keep their place and connecting it again finds them.
  update connected_channels
     set display_name = null, handle = null, comments_cursor = null, metadata = metadata - 'avatar'
   where id = any(v_dead) and (display_name is not null or handle is not null or metadata ? 'avatar');
  delete from channel_identities where channel_id = any(v_dead);

  return jsonb_build_object('comments', v_comments, 'videos', v_videos, 'channels_gone', cardinality(v_dead));
end $$;

revoke all on function public.enqueue_youtube_refresh() from public, anon, authenticated;
revoke all on function public.youtube_data_cleanup() from public, anon, authenticated;
grant execute on function public.enqueue_youtube_refresh() to service_role;
grant execute on function public.youtube_data_cleanup() to service_role;

-- The reads run after YouTube's day starts (08:00 UTC), the clean-up much later.
select cron.schedule('sosial-youtube-refresh', '15 9 * * *', $$ select public.enqueue_youtube_refresh() $$);
select cron.schedule('sosial-youtube-cleanup', '45 3 * * *', $$ select public.youtube_data_cleanup() $$);

CREATE OR REPLACE FUNCTION public.posting_insights(p_workspace uuid, p_tz text DEFAULT 'UTC'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  tz text := case when exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  today date;
  heat jsonb;
  cur int := 0;
  best int := 0;
  a30 int := 0;
  p30 int := 0;
  my_score int := 0;
  pop int := 0;
  below int := 0;
  pct int := null;
  -- null: every channel (p345).
  only_ids uuid[] := public.member_channel_limit(auth.uid(), p_workspace);
begin
  if not is_workspace_member(p_workspace) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  today := (now() at time zone tz)::date;

  with pts as (
    select ps.channel_id, ps.provider::text = 'youtube' as yt, p.sent_at as at,
           coalesce(ps.views, case when ps.provider::text = 'youtube' then 0 end, (ps.likes + ps.comments + ps.shares + ps.saves + ps.clicks)::bigint)::numeric as score
      from post_stats ps
      join posts p on p.id = ps.post_id
     where ps.workspace_id = p_workspace
       and (only_ids is null or ps.channel_id = any(only_ids))
       and p.sent_at >= now() - interval '180 days'
    union all
    select cp.channel_id, cp.provider::text = 'youtube', cp.posted_at,
           coalesce(cp.views, case when cp.provider::text = 'youtube' then 0 end, (cp.likes + cp.comments + cp.shares + cp.saves + cp.clicks)::bigint)::numeric
      from channel_posts cp
     where cp.workspace_id = p_workspace
       and (only_ids is null or cp.channel_id = any(only_ids))
       and cp.post_target_id is null
       and cp.posted_at >= now() - interval '180 days'
  ),
  local as (
    select channel_id, yt,
           extract(dow from at at time zone tz)::int as d,
           extract(hour from at at time zone tz)::int as h,
           score
      from pts
  ),
  per_channel as (
    select channel_id as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local group by channel_id, d, h
  ),
  overall as (
    select null::uuid as c, d, h, round(avg(score), 1) as a, count(*)::int as n
      from local
     -- YouTube never goes into a number made from several channels; alone it may.
     where not yt or (select count(distinct channel_id) from local) = 1
     group by d, h
  )
  select coalesce(jsonb_agg(jsonb_build_object('c', c, 'd', d, 'h', h, 'a', a, 'n', n)), '[]'::jsonb)
    into heat
    from (select * from overall union all select * from per_channel) x;

  with days as (
    select distinct (sent_at at time zone tz)::date as d
      from posts
     where workspace_id = p_workspace and status in ('sent', 'partial') and sent_at is not null
  ),
  g as (select d, d - (row_number() over (order by d))::int as grp from days),
  islands as (select count(*)::int as n, max(d) as last_d from g group by grp)
  select coalesce(max(n), 0), coalesce(max(n) filter (where last_d >= today - 1), 0)
    into best, cur
    from islands;

  with w as (
    select workspace_id,
           count(distinct (sent_at at time zone 'UTC')::date)::int as ad,
           count(*)::int as np
      from posts
     where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
     group by workspace_id
  ),
  s as (select workspace_id, ad, np, ad * 10 + least(np, 60) as score from w)
  select coalesce(max(score) filter (where workspace_id = p_workspace), 0),
         coalesce(max(ad) filter (where workspace_id = p_workspace), 0),
         coalesce(max(np) filter (where workspace_id = p_workspace), 0),
         count(*)::int
    into my_score, a30, p30, pop
    from s;

  select count(*)::int into below
    from (
      select ad * 10 + least(np, 60) as score
        from (
          select count(distinct (sent_at at time zone 'UTC')::date)::int as ad, count(*)::int as np
            from posts
           where status in ('sent', 'partial') and sent_at >= now() - interval '30 days'
           group by workspace_id
        ) t
    ) u
   where score < my_score;

  if my_score > 0 and pop > 0 then
    pct := round(100.0 * below / pop)::int;
  elsif my_score = 0 then
    pct := 0;
  end if;

  return jsonb_build_object(
    'cells', heat,
    'streak', cur,
    'bestStreak', best,
    'activeDays30', a30,
    'posts30', p30,
    'score', my_score,
    'percentile', pct,
    'population', pop,
    'tz', tz
  );
end $function$;

CREATE OR REPLACE FUNCTION public.zap_best_hours(p_workspace_id uuid, p_tz text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with pts as (
    select cp.channel_id, cp.posted_at at time zone p_tz as at,
           coalesce(cp.views, (cp.likes + cp.comments + cp.shares + cp.saves + cp.clicks)::bigint)::numeric as score
      from public.channel_posts cp
     where cp.workspace_id = p_workspace_id and cp.deleted_at is null
       and cp.provider::text <> 'youtube'  -- its numbers stay apart (p389)
       and cp.posted_at >= now() - interval '180 days'
       -- Brand-new posts are still collecting their numbers.
       and cp.posted_at < now() - interval '2 days'
  ), rel as (
    select at, score / nullif(avg(score) over (partition by channel_id), 0) as r from pts
  )
  select coalesce(jsonb_agg(jsonb_build_object('d', d, 'h', h, 'r', r, 'n', n)), '[]'::jsonb)
    from (select extract(dow from at)::int as d, extract(hour from at)::int as h, round(avg(r), 3) as r, count(*)::int as n
            from rel where r is not null group by 1, 2) x;
$function$;

CREATE OR REPLACE FUNCTION public.content_bank_learn_plan(p_workspace_id uuid, p_bank_id uuid DEFAULT NULL::uuid, p_days integer DEFAULT 120)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bank uuid;
  v_cap_setting integer;
  v_folder uuid;
  v_card uuid;
  v_plan text;
  v_cap integer;
  v_limit integer;
  v_used integer;
  v_headroom integer;
  v_week_used integer;
  v_cands jsonb;
begin
  select b.id, b.autolearn_cap, b.autolearn_folder_id, b.autolearn_card_id
    into v_bank, v_cap_setting, v_folder, v_card
  from public.content_banks b
  where b.workspace_id = p_workspace_id
    and ((p_bank_id is null and b.is_default) or b.id = p_bank_id)
  order by b.is_default desc
  limit 1;

  if v_bank is null then
    return jsonb_build_object('error', 'no_bank');
  end if;

  v_plan := public.workspace_plan(p_workspace_id);
  v_cap := case v_plan when 'free' then 2 when 'solo' then 3 else 5 end;
  v_cap := least(v_cap, coalesce(v_cap_setting, 5));

  -- "Weekly" is enforced across manual runs too: everything the bank learned
  -- since Monday counts against the cap, so tapping Learn now cannot drain the
  -- candidate pool (and a free plan's 10-item bank) in one sitting.
  select count(*) into v_week_used
    from public.content_bank_items
    where bank_id = v_bank and learned_at is not null
      and learned_at >= date_trunc('week', now());
  v_cap := greatest(0, v_cap - v_week_used);

  if v_folder is null or not exists (
    select 1 from public.content_bank_folders f
    where f.id = v_folder and f.bank_id = v_bank
  ) then
    insert into public.content_bank_folders (workspace_id, bank_id, parent_id, name)
      values (p_workspace_id, v_bank, null, 'Proven posts')
      returning id into v_folder;
    update public.content_banks set autolearn_folder_id = v_folder where id = v_bank;
  end if;

  -- The plan's item cap is still the law (enforce_content_bank_limit); the
  -- caller decides how many of the remaining slots to spend.
  select bank_items into v_limit
    from public.plan_limits where plan = v_plan;
  select count(*) into v_used
    from public.content_bank_items
    where workspace_id = p_workspace_id and kind <> 'brand';
  v_headroom := case when v_limit is null then 100000 else greatest(0, v_limit - v_used) end;

  -- Best sent posts in the window, one row per distinct caption (a post sent
  -- to four channels shows once, with its best channel), skipping anything
  -- already learned into this bank.
  select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) into v_cands
  from (
    select best.post_target_id, best.post_id, best.provider, best.caption,
           best.remote_url, best.sent_at, best.likes, best.comments,
           best.shares, best.views, best.has_media, best.score
    from (
      select distinct on (scored.caption_key) scored.*
      from (
        select t.id as post_target_id, t.post_id, t.provider::text as provider,
               coalesce(nullif(trim(t.caption), ''), p.body) as caption,
               md5(lower(coalesce(nullif(trim(t.caption), ''), p.body))) as caption_key,
               t.remote_url, coalesce(t.sent_at, t.created_at) as sent_at,
               coalesce(s.likes, 0) as likes,
               coalesce(s.comments, 0) as comments,
               coalesce(s.shares, 0) as shares,
               s.views,
               coalesce(s.likes, 0) + 2 * coalesce(s.comments, 0)
                 + 3 * coalesce(s.shares, 0) + coalesce(s.views, 0) / 100.0 as score,
               exists (select 1 from public.post_media pm where pm.post_id = p.id) as has_media
        from public.post_targets t
        join public.posts p on p.id = t.post_id
        left join public.post_stats s on s.post_target_id = t.id and t.provider::text <> 'youtube'
        where p.workspace_id = p_workspace_id
          and t.status = 'sent'
          and char_length(coalesce(nullif(trim(t.caption), ''), p.body)) >= 20
          and coalesce(t.sent_at, t.created_at) >= now() - make_interval(days => greatest(1, p_days))
          and not exists (
            select 1
            from public.content_bank_items b
            where b.bank_id = v_bank and b.source_post_target_id = t.id
          )
      ) scored
      order by scored.caption_key, scored.score desc
    ) best
    order by best.score desc, best.sent_at desc nulls last
    limit 30
  ) c;

  return jsonb_build_object(
    'bank_id', v_bank,
    'folder_id', v_folder,
    'cap', v_cap,
    'headroom', v_headroom,
    'plan', v_plan,
    'card_id', v_card,
    'candidates', v_cands
  );
end $function$;

CREATE OR REPLACE FUNCTION public.content_bank_import_candidates(p_workspace_id uuid, p_limit integer DEFAULT 20)
 RETURNS TABLE(post_target_id uuid, provider text, caption text, remote_url text, sent_at timestamp with time zone, likes integer, comments integer, shares integer, views bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- One row per distinct caption (a post sent to 4 channels shows once, with
  -- its best channel), then the best of those first.
  select best.post_target_id, best.provider, best.caption, best.remote_url,
         best.sent_at, best.likes, best.comments, best.shares, best.views
  from (
    select distinct on (scored.caption_key) scored.*
    from (
      select t.id as post_target_id, t.provider::text as provider,
             coalesce(nullif(trim(t.caption), ''), p.body) as caption,
             md5(lower(coalesce(nullif(trim(t.caption), ''), p.body))) as caption_key,
             t.remote_url, t.sent_at,
             coalesce(s.likes, 0) as likes, coalesce(s.comments, 0) as comments,
             coalesce(s.shares, 0) as shares, s.views,
             coalesce(s.likes, 0) + 2 * coalesce(s.comments, 0) + 3 * coalesce(s.shares, 0)
               + coalesce(s.views, 0) / 100.0 as score
      from public.post_targets t
      join public.posts p on p.id = t.post_id
      left join public.post_stats s on s.post_target_id = t.id and t.provider::text <> 'youtube'
      where p.workspace_id = p_workspace_id
        and t.status = 'sent'
        and char_length(coalesce(nullif(trim(t.caption), ''), p.body)) >= 20
        -- Skip it when this post's same caption was already imported from any
        -- of its channels.
        and not exists (
          select 1
          from public.content_bank_items b
          join public.post_targets bt on bt.id = b.source_post_target_id
          where b.workspace_id = p_workspace_id
            and bt.post_id = t.post_id
            and coalesce(nullif(trim(bt.caption), ''), p.body) = coalesce(nullif(trim(t.caption), ''), p.body)
        )
    ) scored
    order by scored.caption_key, scored.score desc
  ) best
  order by best.score desc, best.sent_at desc nulls last
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$function$;

CREATE OR REPLACE FUNCTION public.zap_voice_sources(p_workspace_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with ch as (
    select id from public.connected_channels where workspace_id = p_workspace_id and status = 'connected'
  ), dms as (
    select m.id, c.channel_id, m.body as said, m.sent_at as said_at, c.participant_name as person, prev.body as asked
      from public.messages m
      join public.conversations c on c.id = m.conversation_id
      join lateral (
        select i.body from public.messages i
         where i.conversation_id = m.conversation_id and i.direction = 'in' and btrim(i.body) <> ''
           and i.sent_at < m.sent_at and i.sent_at > m.sent_at - interval '7 days'
         order by i.sent_at desc limit 1) prev on true
     where c.workspace_id = p_workspace_id and c.channel_id in (select id from ch)
       and c.platform <> 'whatsapp'
       and m.direction = 'out' and btrim(m.body) <> '' and m.sent_at > now() - interval '365 days'
     order by m.sent_at desc limit 200
  ), replies as (
    select o.id, o.channel_id, o.body as said, o.created_at as said_at, a.author_name as person, a.body as asked
      from public.comments o
      join public.comments a on a.platform = o.platform and a.external_id = o.parent_external_id
                            and a.workspace_id = o.workspace_id and not a.is_own
     where o.workspace_id = p_workspace_id and o.channel_id in (select id from ch)
       and o.is_own and o.kind = 'comment' and btrim(o.body) <> '' and o.status <> 'deleted'
       and o.created_at > now() - interval '365 days'
     order by o.created_at desc limit 200
  ), captions as (
    select p.id, p.channel_id, p.provider, left(p.body, 3000) as said, p.posted_at as said_at,
           case when p.provider::text = 'youtube' then 0
                else p.likes + 2 * p.comments + 3 * p.shares + coalesce(p.views, 0) / 100.0 end::real as score
      from public.channel_posts p
     where p.workspace_id = p_workspace_id and p.channel_id in (select id from ch)
       and p.deleted_at is null and btrim(coalesce(p.body, '')) <> ''
       and p.posted_at > now() - interval '365 days'
     order by p.posted_at desc limit 300
  ), automated as (
    -- What Sosial wrote: rule texts, rule replies and AI drafts sent as they were.
    select t from (
      select distinct t from (
        select reply_text as t from public.auto_reply_rules where workspace_id = p_workspace_id
        union all select dm_text from public.auto_reply_rules where workspace_id = p_workspace_id
        union all select unnest(reply_variants) from public.auto_reply_rules where workspace_id = p_workspace_id
        union all select unnest(dm_variants) from public.auto_reply_rules where workspace_id = p_workspace_id
        union all select reply_text from public.auto_reply_events
                   where workspace_id = p_workspace_id and status = 'sent' and created_at > now() - interval '365 days'
        union all select draft_text from public.ai_reply_drafts
                   where workspace_id = p_workspace_id and status = 'sent'
      ) x where btrim(coalesce(t, '')) <> ''
    ) y limit 2000
  )
  select jsonb_build_object(
    'dms', coalesce((select jsonb_agg(to_jsonb(d)) from dms d), '[]'::jsonb),
    'comments', coalesce((select jsonb_agg(to_jsonb(r)) from replies r), '[]'::jsonb),
    'captions', coalesce((select jsonb_agg(to_jsonb(c)) from captions c), '[]'::jsonb),
    'automated', coalesce((select jsonb_agg(a.t) from automated a), '[]'::jsonb));
$function$;

CREATE OR REPLACE FUNCTION public.zap_week_stats(p_workspace_id uuid, p_week_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text := public.zap_timezone(p_workspace_id);
  v_from timestamptz := (p_week_start::timestamp at time zone v_tz);
  v_to timestamptz := ((p_week_start + 7)::timestamp at time zone v_tz);
  v_prev_from timestamptz := ((p_week_start - 7)::timestamp at time zone v_tz);
  v_zap jsonb;
  v_deals jsonb;
  v_clicks jsonb;
  v_reach jsonb;
  v_prev jsonb;
  v_followers jsonb;
  v_links_total bigint;
  v_links_prev bigint;
begin
  -- What Zap did.
  select jsonb_build_object(
      'posts_scheduled', count(*) filter (where a.kind = 'post' and a.status = 'done' and a.decided_at >= v_from and a.decided_at < v_to),
      'posts_scheduled_auto', count(*) filter (where a.kind = 'post' and a.status = 'done' and a.auto and a.decided_at >= v_from and a.decided_at < v_to),
      'replies_sent', count(*) filter (where a.kind in ('reply', 'handover') and a.target_kind = 'comment' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'dms_sent', count(*) filter (where a.kind in ('dm', 'reply', 'handover') and a.target_kind = 'message' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'sent_auto', count(*) filter (where a.kind in ('reply', 'dm') and a.auto and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'handovers', count(*) filter (where a.kind = 'handover' and a.created_at >= v_from and a.created_at < v_to),
      'edited', count(*) filter (where a.kind in ('reply', 'dm', 'handover') and a.status = 'done' and a.payload ->> 'edited' = 'true' and a.done_at >= v_from and a.done_at < v_to),
      'dismissed', count(*) filter (where a.status = 'rejected' and a.decided_at >= v_from and a.decided_at < v_to),
      'undone', count(*) filter (where a.status = 'undone' and a.undone_at >= v_from and a.undone_at < v_to),
      'failed', count(*) filter (where a.status = 'failed' and a.created_at >= v_from and a.created_at < v_to),
      'rules_saved', count(*) filter (where a.kind = 'rule' and a.status = 'done' and a.done_at >= v_from and a.done_at < v_to),
      'waiting_now', count(*) filter (where a.status = 'proposed' and a.kind in ('reply', 'dm', 'handover', 'post', 'rule')))
    into v_zap
    from public.zap_actions a
   where a.workspace_id = p_workspace_id
     and (a.created_at >= v_prev_from or a.status = 'proposed' or a.done_at >= v_from or a.decided_at >= v_from or a.undone_at >= v_from);
  v_zap := v_zap || jsonb_build_object('posts_published', (
    select count(distinct p.id) from public.posts p join public.post_targets t on t.post_id = p.id
     where p.workspace_id = p_workspace_id and p.zap_action_id is not null
       and t.status = 'sent' and t.sent_at >= v_from and t.sent_at < v_to));

  -- Deals: marked by a person, paid shop orders, form sign-ups.
  select jsonb_build_object(
      'marked', (select count(*) from public.zap_actions a
                  where a.workspace_id = p_workspace_id and a.result ? 'deal'
                    and (a.result -> 'deal' ->> 'at')::timestamptz >= v_from and (a.result -> 'deal' ->> 'at')::timestamptz < v_to),
      'marked_value', coalesce((select jsonb_agg(jsonb_build_object('currency', x.cur, 'amount', x.amt) order by x.amt desc) from (
          select upper(a.result -> 'deal' ->> 'currency') as cur, sum((a.result -> 'deal' ->> 'amount')::numeric) as amt
            from public.zap_actions a
           where a.workspace_id = p_workspace_id and a.result ? 'deal'
             and (a.result -> 'deal' ->> 'amount') is not null and (a.result -> 'deal' ->> 'currency') is not null
             and (a.result -> 'deal' ->> 'at')::timestamptz >= v_from and (a.result -> 'deal' ->> 'at')::timestamptz < v_to
           group by 1) x), '[]'::jsonb),
      'orders', (select count(*) from public.link_orders o
                  where o.workspace_id = p_workspace_id and o.status = 'paid' and o.created_at >= v_from and o.created_at < v_to),
      'order_value', coalesce((select jsonb_agg(jsonb_build_object('currency', x.cur, 'amount', x.amt) order by x.amt desc) from (
          select upper(o.currency) as cur, round(sum(o.amount_total)::numeric / 100, 2) as amt
            from public.link_orders o
           where o.workspace_id = p_workspace_id and o.status = 'paid' and o.created_at >= v_from and o.created_at < v_to
           group by 1) x), '[]'::jsonb),
      'signups', (select count(*) from public.link_form_responses f
                   where f.workspace_id = p_workspace_id and f.created_at >= v_from and f.created_at < v_to))
    into v_deals;

  -- Clicks: link pages, and Zap's tracked links (week = total minus last report's total).
  select coalesce(sum(s.clicks), 0) into v_links_total from public.short_links s
   where s.workspace_id = p_workspace_id and s.origin = 'zap';
  select (r.stats -> 'clicks' ->> 'zap_links_total')::bigint into v_links_prev from public.zap_reports r
   where r.workspace_id = p_workspace_id and r.week_start = p_week_start - 7;
  select jsonb_build_object(
      'link_page_views', coalesce(sum(d.views), 0),
      'link_page_clicks', coalesce(sum(d.clicks), 0),
      'zap_links_total', v_links_total,
      'zap_links', case when v_links_prev is null then null else greatest(0, v_links_total - v_links_prev) end)
    into v_clicks
    from public.link_stats_daily d
   where d.workspace_id = p_workspace_id and d.day >= p_week_start and d.day < p_week_start + 7;

  -- Reach of this account's own posts (every post, not only Zap's).
  select jsonb_build_object(
      'posts', count(*),
      'views', coalesce(sum(cp.views), 0),
      'likes', coalesce(sum(cp.likes), 0),
      'comments', coalesce(sum(cp.comments), 0),
      'shares', coalesce(sum(cp.shares), 0),
      'saves', coalesce(sum(cp.saves), 0),
      'engagement', coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0))
    into v_reach
    from public.channel_posts cp
   where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to;
  select jsonb_build_object(
      'posts', count(*),
      'views', coalesce(sum(cp.views), 0),
      'engagement', coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0))
    into v_prev
    from public.channel_posts cp
   where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null and cp.posted_at >= v_prev_from and cp.posted_at < v_from;

  -- Followers: channels with a count at both ends of the week.
  with ends as (
    select h.channel_id,
           (select h2.followers from public.channel_stats_history h2
             where h2.channel_id = h.channel_id and h2.captured_on <= p_week_start - 1
             order by h2.captured_on desc limit 1) as before,
           (select h3.followers from public.channel_stats_history h3
             where h3.channel_id = h.channel_id and h3.captured_on <= p_week_start + 6
             order by h3.captured_on desc limit 1) as now
      from (select distinct channel_id from public.channel_stats_history
             where workspace_id = p_workspace_id and provider::text <> 'youtube' and captured_on between p_week_start - 14 and p_week_start + 6) h
  )
  select jsonb_build_object('before', coalesce(sum(before), 0), 'now', coalesce(sum(now), 0),
                            'change', coalesce(sum(now - before), 0), 'channels', count(*))
    into v_followers
    from ends where before is not null and now is not null;

  return jsonb_build_object(
    'week', jsonb_build_object('start', p_week_start, 'end', p_week_start + 6, 'timezone', v_tz),
    'goal', (select s.goals ->> 'main' from public.zap_settings s where s.workspace_id = p_workspace_id),
    'zap', v_zap,
    'deals', v_deals,
    'clicks', v_clicks,
    'reach', v_reach || jsonb_build_object('prev', v_prev, 'followers', v_followers),
    -- Each YouTube channel on its own, its videos of the week as YouTube counts them.
    'youtube', coalesce((select jsonb_agg(to_jsonb(y) order by y.name) from (
        select coalesce(c.display_name, 'YouTube') as name, cs.followers as subscribers,
               count(cp.id) as videos, coalesce(sum(cp.views), 0) as views,
               coalesce(sum(cp.likes), 0) as likes, coalesce(sum(cp.comments), 0) as comments
          from public.connected_channels c
          left join public.channel_stats cs on cs.channel_id = c.id
          left join public.channel_posts cp on cp.channel_id = c.id and cp.deleted_at is null
                                            and cp.posted_at >= v_from and cp.posted_at < v_to
         where c.workspace_id = p_workspace_id and c.provider::text = 'youtube' and c.status = 'connected'
         group by c.id, c.display_name, cs.followers) y), '[]'::jsonb),
    'networks', coalesce((select jsonb_agg(to_jsonb(n) order by n.engagement desc) from (
        select cp.provider, count(*) as posts, coalesce(sum(cp.views), 0) as views,
               coalesce(sum(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to
         group by 1) n), '[]'::jsonb),
    -- Formats over 4 weeks, so one post doesn't decide it.
    'formats', coalesce((select jsonb_agg(to_jsonb(f) order by f.avg_engagement desc) from (
        select coalesce(cp.media_kind, 'text') as format, count(*) as posts,
               round(avg(coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0)), 1) as avg_engagement,
               round(avg(coalesce(cp.views, 0))) as avg_views
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null
           and cp.posted_at >= v_to - interval '28 days' and cp.posted_at < v_to - interval '1 day'
         group by 1 having count(*) >= 3) f), '[]'::jsonb),
    'top', coalesce((select jsonb_agg(to_jsonb(t)) from (
        select cp.provider, cp.url, left(regexp_replace(coalesce(cp.body, ''), '\s+', ' ', 'g'), 220) as text,
               coalesce(cp.media_kind, 'text') as format, coalesce(cp.views, 0) as views,
               coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null and cp.posted_at >= v_from and cp.posted_at < v_to
         order by 6 desc, 5 desc limit 3) t), '[]'::jsonb),
    'weakest', coalesce((select jsonb_agg(to_jsonb(t)) from (
        select cp.provider, left(regexp_replace(coalesce(cp.body, ''), '\s+', ' ', 'g'), 220) as text,
               coalesce(cp.media_kind, 'text') as format, coalesce(cp.views, 0) as views,
               coalesce(cp.likes, 0) + coalesce(cp.comments, 0) + coalesce(cp.shares, 0) + coalesce(cp.saves, 0) as engagement
          from public.channel_posts cp
         where cp.workspace_id = p_workspace_id and cp.provider::text <> 'youtube' and cp.deleted_at is null and btrim(coalesce(cp.body, '')) <> ''
           and cp.posted_at >= v_to - interval '28 days' and cp.posted_at < v_to - interval '2 days'
         order by 5 asc, 4 asc limit 3) t), '[]'::jsonb)
  );
end;
$function$;

commit;
