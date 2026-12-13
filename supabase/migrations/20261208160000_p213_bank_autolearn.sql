-- P213 · Content bank auto-learn: the workspace's best posts become style
-- examples on a schedule, so the AI's voice model improves without anyone
-- importing by hand.
--
-- The loop (see the content-bank edge function, action "learn"):
--   1. content_bank_learn_plan(bank)      ranks this workspace's sent posts,
--                                         creates/reuses the "Proven posts"
--                                         folder, says how many may be added
--   2. the function picks up to N winners with diversity rules and inserts
--      them as kind 'post', use_for 'style', with the numbers that earned them
--   3. content_bank_learn_finalize(bank)  pins the newest 5, prunes the folder
--                                         to 26, records the run
--   4. once a week the edge function also distils those winners into one
--      pinned "Style card" note (one AI call; a deterministic card if the
--      workspace has no AI or no credits).
--
-- Guardrails, all enforced here rather than in the prompt:
--   · a learned post is always use_for 'style' — it teaches voice, never facts
--   · exactly the newest 5 learned posts are pinned, and content_bank_search
--     returns brand + pinned, so the prompt window is bounded by construction
--   · the folder keeps 26 examples (six months); older ones are deleted
--   · weekly cap: free 2 · solo 3 · team/business/ultimate 5, and the bank's
--     own autolearn_cap can only lower it
--   · the plan's bank_items cap still applies (headroom is reported, not
--     bypassed)
--
-- Nothing here runs unless a bank has autolearn = true. Milestone IDs:
-- migrations/20261208160000_p213_bank_autolearn.sql

-- ------------------------------------------------------------ columns ---
alter table public.content_banks
  add column if not exists autolearn boolean not null default false,
  add column if not exists autolearn_cap smallint not null default 5,
  -- The folder this bank's weekly winners land in (created on first run).
  add column if not exists autolearn_folder_id uuid
    references public.content_bank_folders(id) on delete set null,
  add column if not exists autolearn_last_run_at timestamptz,
  -- The current Style card item. Rewritten in place each week, so the card
  -- costs one item on every plan and old versions don't pile up.
  add column if not exists autolearn_card_id uuid
    references public.content_bank_items(id) on delete set null;

do $$
begin
  alter table public.content_banks
    add constraint content_banks_autolearn_cap check (autolearn_cap between 1 and 5);
exception
  when duplicate_object then null;
end $$;

alter table public.content_bank_items
  -- Set on items the weekly job added; null for anything a person saved.
  add column if not exists learned_at timestamptz,
  -- Where the post was published (x, instagram, tiktok, ...), for the card.
  add column if not exists provider text,
  -- The numbers that earned it a place: likes/comments/shares/views/score.
  add column if not exists performance jsonb,
  -- Text-only vs text+media is a style signal, so it is stored, not inferred.
  add column if not exists has_media boolean not null default false;

create index if not exists content_bank_items_learned_idx
  on public.content_bank_items (bank_id, folder_id, learned_at desc)
  where learned_at is not null;

-- --------------------------------------------------------------- plan ---
-- Everything the picker needs in one round trip: the folder, the cap the
-- workspace may use, the plan headroom, the current card, and up to 30 ranked
-- candidates (so the caller can apply diversity rules and still fill the cap).
-- Service role only: it reads across post_targets and post_stats.
create or replace function public.content_bank_learn_plan(
  p_workspace_id uuid,
  p_bank_id uuid default null,
  p_days integer default 120
)
returns jsonb
language plpgsql security definer set search_path = public as $$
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
        left join public.post_stats s on s.post_target_id = t.id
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
end $$;

revoke all on function public.content_bank_learn_plan(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.content_bank_learn_plan(uuid, uuid, integer) to service_role;

-- ----------------------------------------------------------- finalize ---
-- Pin the newest 5 learned posts (the ones the AI always sees), unpin the
-- rest, and keep the folder at 26 examples. Idempotent: running it twice is
-- a no-op. Deleting old examples is safe — they stay on the networks and the
-- Style card keeps their distilled lesson.
create or replace function public.content_bank_learn_finalize(
  p_workspace_id uuid,
  p_bank_id uuid
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_folder uuid;
  v_keep uuid[];
  v_total integer;
  v_pinned integer;
  v_pruned integer;
begin
  select autolearn_folder_id into v_folder
    from public.content_banks
    where id = p_bank_id and workspace_id = p_workspace_id;

  if v_folder is null then
    return jsonb_build_object('error', 'no_folder');
  end if;

  select coalesce(array_agg(id), '{}') into v_keep
  from (
    select id from public.content_bank_items
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null
    order by learned_at desc, created_at desc
    limit 5
  ) k;

  update public.content_bank_items
    set pinned = (id = any(v_keep))
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null
      and pinned is distinct from (id = any(v_keep));

  select count(*) into v_total
    from public.content_bank_items
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null;

  select coalesce(array_agg(id), '{}') into v_keep
  from (
    select id from public.content_bank_items
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null
    order by learned_at desc, created_at desc
    limit 26
  ) k;

  delete from public.content_bank_items
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null
      and not (id = any(v_keep));
  get diagnostics v_pruned = row_count;

  -- The folder size after pruning is what "learned" means; the caller also
  -- gets how many were dropped in this run.
  v_total := v_total - v_pruned;

  select count(*) into v_pinned
    from public.content_bank_items
    where bank_id = p_bank_id and folder_id = v_folder and learned_at is not null and pinned;

  update public.content_banks
    set autolearn_last_run_at = now()
    where id = p_bank_id;

  return jsonb_build_object(
    'folder_id', v_folder,
    'learned', v_total,
    'pinned', v_pinned,
    'pruned', v_pruned
  );
end $$;

revoke all on function public.content_bank_learn_finalize(uuid, uuid) from public, anon, authenticated;
grant execute on function public.content_bank_learn_finalize(uuid, uuid) to service_role;

-- ------------------------------------------------------------- weekly ---
-- job_queue.kind is a CHECK list (p136 was the last to rewrite it). The new
-- job loses the insert without this line, so the list is rewritten in full
-- rather than appended to.
alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (
  kind in (
    'publish_target','refresh_token','snapshot_analytics','cleanup_media',
    'send_invite','sync_avatars','send_push','delete_post_target',
    'sync_inbox','sync_comments','send_message','reply_comment',
    'meta_subscribe','moderate_comment','auto_reply','push_user',
    'learn_bank'
  )
);

-- One job per bank with autolearn on, Monday 05:10 UTC. Idempotent per ISO
-- week, so a re-run of the cron line can't double-learn.
create or replace function public.enqueue_bank_learn()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
begin
  insert into job_queue (kind, payload, run_at, idempotency_key)
  select 'learn_bank',
         jsonb_build_object('workspace_id', b.workspace_id, 'bank_id', b.id),
         now(),
         'bank_learn:' || b.id::text || ':' || to_char(now(), 'IYYYIW')
  from public.content_banks b
  where b.autolearn
  on conflict (idempotency_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.enqueue_bank_learn() from public, anon, authenticated;
grant execute on function public.enqueue_bank_learn() to service_role;

do $$
begin
  perform cron.schedule('sosial-enqueue-bank-learn', '10 5 * * 1', 'select public.enqueue_bank_learn()');
exception
  when duplicate_object then null;
  when undefined_table then null;
end $$;

-- --------------------------------------------------------- prompt room ---
-- Brand + 5 pinned winners + the Style card is 7 rows, and the card has to be
-- in the prompt. Raise the always-included ceiling from 6 to 8; the character
-- budget in bankPromptBlocks (not this limit) is what actually bounds a
-- prompt. Order is unchanged: brand first, then newest pinned.
create or replace function public.content_bank_search(
  p_workspace_id uuid,
  p_query text,
  p_limit integer default 5,
  p_bank_id uuid default null
)
returns table (
  id uuid, kind text, title text, body text, use_for text,
  pinned boolean, source_url text, rank real
)
language sql stable security invoker set search_path = public as $$
  with bank as (
    select coalesce(
      (select b.id from public.content_banks b where b.id = p_bank_id and b.workspace_id = p_workspace_id),
      (select b.id from public.content_banks b where b.workspace_id = p_workspace_id and b.is_default)
    ) as id
  ),
  words as (
    select distinct w
    from regexp_split_to_table(lower(left(coalesce(p_query, ''), 500)), '[^[:alnum:]]+') as w
    where char_length(w) >= 3
    limit 24
  ),
  q as (
    select case when count(*) = 0 then null
      else to_tsquery('simple', string_agg(quote_literal(w), ' | '))
    end as tsq
    from words
  ),
  fixed as (
    select i.id, i.kind, i.title, i.body, i.use_for, i.pinned, i.source_url,
           -- Brand first, then pinned notes (the Style card is a note) so the
           -- "follow the summary" instruction is never ambiguous, then the
           -- pinned examples newest-first. The tiny row-number offset makes
           -- equal-rank order deterministic instead of table order.
           (case when i.kind = 'brand' then 2000
                 when i.kind = 'note' then 1500
                 else 1000 end)::real
             - (row_number() over (order by i.updated_at desc))::real / 1000 as rank
    from public.content_bank_items i, bank
    where i.workspace_id = p_workspace_id and i.bank_id = bank.id
      and (i.kind = 'brand' or i.pinned)
    order by (i.kind = 'brand') desc, i.updated_at desc
    limit 8
  ),
  matched as (
    select i.id, i.kind, i.title, i.body, i.use_for, i.pinned, i.source_url,
           ts_rank(i.search, q.tsq) as rank
    from public.content_bank_items i, q, bank
    where q.tsq is not null
      and i.workspace_id = p_workspace_id
      and i.bank_id = bank.id
      and i.kind <> 'brand'
      and not i.pinned
      and i.search @@ q.tsq
    order by rank desc, i.updated_at desc
    limit greatest(1, least(coalesce(p_limit, 5), 10))
  )
  select f.id, f.kind, f.title, left(f.body, 1500), f.use_for, f.pinned, f.source_url, f.rank from fixed f
  union all
  select m.id, m.kind, m.title, left(m.body, 1500), m.use_for, m.pinned, m.source_url, m.rank from matched m
  order by rank desc;
$$;

grant execute on function public.content_bank_search(uuid, text, integer, uuid) to authenticated, service_role;
