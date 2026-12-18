-- P299 · Zap skills, still suggest only (docs/zap-plan.md, Phase 3).
--
-- Three skills learn to propose; nothing here sends, schedules or switches
-- anything on. Every result is a row in zap_actions for a person to decide.
--
--   zap_voice              how the account writes: a short profile, refreshed
--                          weekly by the zap_daily job
--   zap_voice_examples     the owner's own past replies (each with the message
--                          it answered, personal details already removed by the
--                          worker) and captions. Used for that workspace only;
--                          rows go with the channel, and the weekly refresh
--                          drops channels that are no longer connected
--   zap_voice_sources()    raw writing to learn from, plus the texts Sosial
--                          sent by itself so the worker can leave those out
--   zap_voice_for()        profile + the most similar past exchanges
--   zap_workspace_facts()  what the published link pages say (products,
--                          prices, links, FAQ, places, forms)
--   zap_tracked_link()     one short link per address, so clicks from Zap's
--                          DMs are counted
--   zap_best_hours()       which hours do better than usual, per weekday
--   zap_calendar()         the next 7 days in the account's own timezone
--   zap_post_material()    channels, bank notes, photos and recent captions
--   zap_expire_proposals() proposals nobody can use any more
--
-- All functions are for the service role (the worker) only.

begin;

-- ------------------------------------------------------------------ voice ---
create table if not exists public.zap_voice (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  profile text not null default '' check (char_length(profile) <= 4000),
  stats jsonb not null default '{}'::jsonb,
  learned_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.zap_voice enable row level security;
drop policy if exists zap_voice_read on public.zap_voice;
create policy zap_voice_read on public.zap_voice for select to authenticated
  using (public.is_workspace_member(workspace_id));

create table if not exists public.zap_voice_examples (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  channel_id uuid not null references public.connected_channels (id) on delete cascade,
  -- edit: the owner corrected a Zap draft (Phase 4); kept across refreshes.
  source text not null check (source in ('dm', 'comment', 'caption', 'edit')),
  source_id text not null check (char_length(source_id) <= 200),
  asked text not null default '' check (char_length(asked) <= 1000),
  said text not null check (char_length(said) between 1 and 3000),
  score real not null default 0,
  said_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, source, source_id)
);
create index if not exists zap_voice_examples_ws_idx on public.zap_voice_examples (workspace_id, source, said_at desc);
alter table public.zap_voice_examples enable row level security;
-- No policies: service role only (it holds customers' questions).

create or replace function public.zap_voice_sources(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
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
           (p.likes + 2 * p.comments + 3 * p.shares + coalesce(p.views, 0) / 100.0)::real as score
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
$$;

-- Replace what was learned, in one transaction. Owner edits stay. Channels
-- are checked again here, so an example can never land in another workspace.
create or replace function public.zap_voice_save(p_workspace_id uuid, p_profile text, p_stats jsonb, p_examples jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  delete from public.zap_voice_examples e
   where e.workspace_id = p_workspace_id
     and (e.source <> 'edit'
          or not exists (select 1 from public.connected_channels c where c.id = e.channel_id and c.status = 'connected'));
  insert into public.zap_voice_examples (workspace_id, channel_id, source, source_id, asked, said, score, said_at)
  select p_workspace_id, c.id, x.source, x.source_id, left(coalesce(x.asked, ''), 1000), left(x.said, 3000),
         coalesce(x.score, 0), coalesce(x.said_at, now())
    from jsonb_to_recordset(coalesce(p_examples, '[]'::jsonb))
           as x(channel_id uuid, source text, source_id text, asked text, said text, score real, said_at timestamptz)
    join public.connected_channels c on c.id = x.channel_id and c.workspace_id = p_workspace_id
   where x.source in ('dm', 'comment', 'caption') and btrim(coalesce(x.said, '')) <> ''
  on conflict (workspace_id, source, source_id) do nothing;
  get diagnostics v_n = row_count;
  insert into public.zap_voice (workspace_id, profile, stats, learned_at)
  values (p_workspace_id, left(coalesce(p_profile, ''), 4000), coalesce(p_stats, '{}'::jsonb), now())
  on conflict (workspace_id) do update set
    profile = excluded.profile, stats = excluded.stats, learned_at = excluded.learned_at, updated_at = now();
  return v_n;
end;
$$;

-- The profile, and the past exchanges closest to this message (p_kind comment
-- or message), or the best captions (p_kind caption).
create or replace function public.zap_voice_for(p_workspace_id uuid, p_text text, p_kind text, p_limit integer default 5)
returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  with ex as (
    select e.source, e.asked, e.said, e.said_at,
           case when p_kind = 'caption' then e.score
                else similarity(lower(left(e.asked, 500)), lower(left(coalesce(p_text, ''), 500)))
                     + case when e.source = 'edit' then 0.2
                            when e.source = case p_kind when 'message' then 'dm' else 'comment' end then 0.1
                            else 0 end
           end as fit
      from public.zap_voice_examples e
      join public.connected_channels c on c.id = e.channel_id and c.status = 'connected'
     where e.workspace_id = p_workspace_id
       and (e.source = 'caption') = (p_kind = 'caption')
     order by fit desc, e.said_at desc
     limit greatest(1, least(coalesce(p_limit, 5), 10))
  )
  select jsonb_build_object(
    'profile', coalesce((select v.profile from public.zap_voice v where v.workspace_id = p_workspace_id), ''),
    'examples', coalesce((select jsonb_agg(jsonb_build_object('source', x.source, 'asked', x.asked, 'said', x.said)
                                           order by x.fit desc, x.said_at desc) from ex x), '[]'::jsonb));
$$;

-- ------------------------------------------------------------------ facts ---
create or replace function public.zap_workspace_facts(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'handle', p.handle, 'form_code', p.form_code, 'title', p.title, 'bio', p.bio,
           'blocks', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'kind', b.kind, 'title', b.title, 'subtitle', b.subtitle, 'url', b.url, 'price', b.price,
                      'faq', case when b.kind = 'faq' then b.data -> 'faq' end,
                      'place', case when b.kind = 'map' then b.data ->> 'place' end) order by b.position)
               from (select * from public.link_blocks b
                      where b.page_id = p.id and b.visible and b.deleted_at is null
                        and b.kind in ('link', 'product', 'faq', 'map', 'form', 'header')
                      order by b.position limit 40) b), '[]'::jsonb))
           order by p.created_at), '[]'::jsonb)
    from (select * from public.link_pages
           where workspace_id = p_workspace_id and published order by created_at limit 5) p;
$$;

-- ----------------------------------------------------------- tracked links ---
alter table public.short_links add column if not exists origin text not null default 'user'
  check (origin in ('user', 'zap'));
create unique index if not exists short_links_zap_target_uniq
  on public.short_links (workspace_id, target) where origin = 'zap';

-- The short code for an address, made once per workspace and then reused.
-- null when it can't be shortened (the caller keeps the plain address).
create or replace function public.zap_tracked_link(p_workspace_id uuid, p_url text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_url text := btrim(coalesce(p_url, ''));
  v_code text;
begin
  if not exists (select 1 from public.zap_access a where a.workspace_id = p_workspace_id) then return null; end if;
  select code into v_code from public.short_links where workspace_id = p_workspace_id and target = v_url and origin = 'zap';
  if v_code is not null then return v_code; end if;
  begin
    insert into public.short_links (workspace_id, target, origin) values (p_workspace_id, v_url, 'zap') returning code into v_code;
  exception
    when unique_violation then
      select code into v_code from public.short_links where workspace_id = p_workspace_id and target = v_url and origin = 'zap';
    when check_violation then
      return null; -- not a web address, already a short link, or the 500 limit
  end;
  return v_code;
end;
$$;

-- --------------------------------------------------------------- calendar ---
-- A proposed post fills one day, once.
alter table public.zap_actions add column if not exists plan_day date;
create unique index if not exists zap_actions_post_day_uniq on public.zap_actions (workspace_id, plan_day)
  where plan_day is not null and status in ('thinking', 'proposed', 'approved', 'done');

-- The owner's own setting, else the zone their posts were last planned in.
create or replace function public.zap_timezone(p_workspace_id uuid)
returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select n.name from public.zap_settings s join pg_timezone_names n on n.name = s.role ->> 'timezone'
      where s.workspace_id = p_workspace_id limit 1),
    (select p.timezone from public.posts p
      where p.workspace_id = p_workspace_id and p.timezone is not null and p.timezone <> 'UTC'
        and exists (select 1 from pg_timezone_names n where n.name = p.timezone)
      order by p.created_at desc limit 1),
    'UTC');
$$;

-- Each post is compared with its own channel's average, so a big network does
-- not drown a small one: 1.0 = as usual, 2.0 = twice as good.
create or replace function public.zap_best_hours(p_workspace_id uuid, p_tz text)
returns jsonb
language sql stable security definer set search_path = public as $$
  with pts as (
    select cp.channel_id, cp.posted_at at time zone p_tz as at,
           coalesce(cp.views, (cp.likes + cp.comments + cp.shares + cp.saves + cp.clicks)::bigint)::numeric as score
      from public.channel_posts cp
     where cp.workspace_id = p_workspace_id and cp.deleted_at is null
       and cp.posted_at >= now() - interval '180 days'
       -- Brand-new posts are still collecting their numbers.
       and cp.posted_at < now() - interval '2 days'
  ), rel as (
    select at, score / nullif(avg(score) over (partition by channel_id), 0) as r from pts
  )
  select coalesce(jsonb_agg(jsonb_build_object('d', d, 'h', h, 'r', r, 'n', n)), '[]'::jsonb)
    from (select extract(dow from at)::int as d, extract(hour from at)::int as h, round(avg(r), 3) as r, count(*)::int as n
            from rel where r is not null group by 1, 2) x;
$$;

-- Tomorrow to 7 days ahead, in the account's timezone. open = nothing planned
-- and nothing proposed.
create or replace function public.zap_calendar(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with z as (select public.zap_timezone(p_workspace_id) as tz),
  days as (select (now() at time zone z.tz)::date + i as day, z.tz from z, generate_series(1, 7) i),
  state as (
    select d.day, d.tz,
      exists (select 1 from public.posts p
               where p.workspace_id = p_workspace_id and p.status in ('approval', 'queued', 'publishing', 'sent', 'partial')
                 and (p.scheduled_at at time zone d.tz)::date = d.day) as busy,
      exists (select 1 from public.zap_actions a
               where a.workspace_id = p_workspace_id and a.plan_day = d.day
                 -- A day the owner said no to stays empty.
                 and a.status in ('thinking', 'proposed', 'approved', 'done', 'rejected')) as proposed
      from days d
  )
  select jsonb_build_object(
    'timezone', (select tz from z),
    'planned', (select count(*) from state where busy or proposed),
    'open', coalesce((select jsonb_agg(day order by day) from state where not busy and not proposed), '[]'::jsonb),
    'best_hours', public.zap_best_hours(p_workspace_id, (select tz from z)));
$$;

-- What a post can be made from.
create or replace function public.zap_post_material(p_workspace_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  with used as (
    select a.payload from public.zap_actions a
     where a.workspace_id = p_workspace_id and a.kind = 'post' and a.created_at > now() - interval '30 days'
       and a.status in ('thinking', 'proposed', 'approved', 'done', 'rejected')
  ), used_sources as (
    select s.id, count(*) as n from used u, jsonb_array_elements_text(
      case when jsonb_typeof(u.payload -> 'sources') = 'array' then u.payload -> 'sources' else '[]'::jsonb end) s(id) group by 1
  )
  select jsonb_build_object(
    'channels', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'provider', c.provider) order by c.connected_at)
                            from public.connected_channels c
                           where c.workspace_id = p_workspace_id and c.status = 'connected'), '[]'::jsonb),
    -- Least used first, then a different order every day.
    'notes', coalesce((select jsonb_agg(to_jsonb(n) - 'rk' order by n.rk) from (
        select i.id, i.kind, i.title, left(i.body, 900) as body,
               row_number() over (order by (i.kind = 'brand') desc, coalesce(us.n, 0), md5(i.id::text || current_date::text)) as rk
          from public.content_bank_items i left join used_sources us on us.id = i.id::text
         where i.workspace_id = p_workspace_id and i.use_for <> 'style' and i.kind <> 'media' and btrim(i.body) <> ''
         order by rk limit 10) n), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(to_jsonb(m) - 'rk' order by m.rk) from (
        select i.media_id, a.kind, left(i.title || '. ' || i.body, 300) as about,
               row_number() over (order by md5(i.id::text || current_date::text)) as rk
          from public.content_bank_items i join public.media_assets a on a.id = i.media_id and a.workspace_id = p_workspace_id
         where i.workspace_id = p_workspace_id and i.kind = 'media' and a.status = 'ready'
           and (a.expires_at is null or a.expires_at > now() + interval '8 days')
           and not exists (select 1 from used u where u.payload ->> 'media_id' = i.media_id::text)
         order by rk limit 12) m), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(r.t) from (
        select t from (
          select left(cp.body, 400) as t, cp.posted_at as at from public.channel_posts cp
           where cp.workspace_id = p_workspace_id and cp.deleted_at is null and btrim(coalesce(cp.body, '')) <> ''
             and cp.posted_at > now() - interval '45 days'
          union all
          select left(p.body, 400), p.created_at from public.posts p
           where p.workspace_id = p_workspace_id and btrim(coalesce(p.body, '')) <> '' and p.status in ('approval', 'queued')
          union all
          select left(c.value, 400), now() from used u, jsonb_each_text(
            case when jsonb_typeof(u.payload -> 'captions') = 'object' then u.payload -> 'captions' else '{}'::jsonb end) c
        ) x order by at desc limit 150) r), '[]'::jsonb));
$$;

-- ---------------------------------------------------------------- tidy up ---
create or replace function public.zap_expire_proposals(p_workspace_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  update public.zap_actions a set status = 'expired'
   where a.workspace_id = p_workspace_id
     and ((a.kind = 'post' and a.status in ('thinking', 'proposed')
           and (a.plan_day < (now() at time zone public.zap_timezone(p_workspace_id))::date
                -- A crashed run must not hold its day.
                or (a.status = 'thinking' and a.created_at < now() - interval '1 hour')))
       or (a.kind in ('reply', 'dm', 'handover') and a.status = 'proposed' and a.created_at < now() - interval '7 days'));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'zap_voice_sources(uuid)', 'zap_voice_save(uuid, text, jsonb, jsonb)', 'zap_voice_for(uuid, text, text, integer)',
    'zap_workspace_facts(uuid)', 'zap_tracked_link(uuid, text)', 'zap_timezone(uuid)', 'zap_best_hours(uuid, text)',
    'zap_calendar(uuid)', 'zap_post_material(uuid)', 'zap_expire_proposals(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
