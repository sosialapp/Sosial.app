-- p384: Zap does not learn its writing style from WhatsApp chats.
-- zap_voice_sources (p299) took sent messages from every connected channel, so
-- WhatsApp replies and the question before them could reach OpenAI. The privacy
-- policy and our answers to Meta say WhatsApp chats are not sent there.
-- Same function, one line more. Safe to run twice.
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

-- Styles learned with WhatsApp replies in them: see the note in docs/whatsapp-meta-review.md.
