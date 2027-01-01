-- P378 · The CRM in simple pages: Leads (a board that fits the screen) and
-- Customers (people who bought: how often, how much, where they came from).
-- Additive: the web that is still open keeps working, so run this before the
-- new web starts. No data changes. Safe to run again.

-- As p377. p_won_days: Converted holds only who came there in the last days;
-- everyone who bought is on the Customers page. Null: all of them, as before.
drop function if exists public.crm_people_board(uuid, jsonb, text, text, integer);
create or replace function public.crm_people_board(
  p_workspace uuid, p_rules jsonb default '{}', p_sort text default 'recent', p_hide text default null, p_per integer default 30, p_won_days integer default null)
returns jsonb language sql stable security invoker set search_path = public as $$
  with hits as materialized (
    select h.*, k.stage_at from public.crm_matches(p_workspace, p_rules, p_hide) h
      left join public.customer_cards k on k.id = h.card_id
     where p_won_days is null or h.stage <> 'customer' or k.stage_at >= now() - make_interval(days => p_won_days)
  ), money as materialized (
    select d.card_id, sum(d.value) filter (where s.kind = 'open') as open_value, sum(d.value) filter (where s.kind = 'won') as won_value
      from public.deals d join public.deal_stages s on s.id = d.stage_id
     where d.workspace_id = p_workspace and d.card_id is not null group by d.card_id
  ), ranked as (
    select h.*, case when h.stage = 'customer' then m.won_value when h.stage <> 'closed' then m.open_value end as value,
           row_number() over (partition by h.stage
             order by case when p_sort = 'heat' then h.heat end desc nulls last, h.last_message_at desc nulls last, lower(h.person_name), h.channel_id, h.customer_key) as n
      from hits h left join money m on m.card_id = h.card_id
  )
  select jsonb_build_object(
    'total', (select count(*) from hits),
    'promo', (select count(*) from hits where promo = 'yes'),
    'stages', coalesce((
      select jsonb_object_agg(t.stage, jsonb_build_object('total', t.total, 'value', t.value, 'rows', (
        select jsonb_agg((to_jsonb(r) - 'n') || jsonb_build_object('line', l.line, 'line_file', l.file, 'line_out', l.out, 'line_at', l.at) order by r.n)
          from ranked r
          left join lateral (
            select left(m.body, 160) as line, case when m.extra ? 'deleted' then 'deleted' else m.attachments -> 0 ->> 'type' end as file, m.direction = 'out' as out, m.sent_at as at
              from public.messages m where m.conversation_id = r.conversation_id order by m.sent_at desc limit 1) l on true
         where r.stage = t.stage and r.n <= least(greatest(p_per, 1), 300))))
        from (select stage, count(*) as total, coalesce(sum(value), 0) as value from ranked group by stage) t), '{}'));
$$;

-- The campaign that made someone write for the first time, if one did. Their
-- chat may start with our own message, so only what they wrote counts.
create or replace function public.crm_came_from(p_channel uuid, p_key text, p_conversation uuid)
returns text language sql stable security definer set search_path = public as $$
  select c.name
    from public.whatsapp_campaign_people p join public.whatsapp_campaigns c on c.id = p.campaign_id
   where public.can_use_channel(p_channel)
     and p.channel_id = p_channel and p.customer_key = p_key and not c.test and p.replied_at is not null
     and exists (select 1 from public.conversations v where v.id = p_conversation and v.channel_id = p_channel and v.customer_key = p_key)
     and not exists (select 1 from public.messages m where m.conversation_id = p_conversation and m.direction = 'in' and m.sent_at < p.started_at)
   order by p.started_at limit 1;
$$;

/**
 * People who bought: Converted, or with a sale. p_show: all, again (two sales
 * or more) or quiet (no sale and no word for 60 days). p_sort: recent (last
 * sale first) or spent. The counts are for the search, not for p_show.
 */
create or replace function public.crm_buyers(
  p_workspace uuid, p_search text default null, p_show text default 'all', p_sort text default 'recent', p_hide text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb language sql stable security invoker set search_path = public as $$
  with sales as materialized (
    select d.card_id, count(*) as orders, sum(d.value) as spent, max(d.closed_at) as last_sale_at
      from public.deals d join public.deal_stages s on s.id = d.stage_id
     where d.workspace_id = p_workspace and d.card_id is not null and s.kind = 'won' group by d.card_id
  ), hits as materialized (
    select h.*, coalesce(m.orders, 0) as orders, coalesce(m.spent, 0) as spent, m.last_sale_at,
           coalesce(m.last_sale_at, k.stage_at) as bought_at,
           coalesce(m.orders, 0) >= 2 as again,
           greatest(m.last_sale_at, k.stage_at, h.last_in_at) < now() - interval '60 days' as quiet
      from public.crm_matches(p_workspace, jsonb_build_object('search', p_search), p_hide) h
      join public.customer_cards k on k.id = h.card_id
      left join sales m on m.card_id = h.card_id
     where h.stage = 'customer' or m.orders > 0
  ), page as (
    select h.*, row_number() over (order by case when p_sort = 'spent' then h.spent end desc nulls last, h.bought_at desc, h.card_id) as n
      from hits h where case p_show when 'again' then h.again when 'quiet' then h.quiet else true end
     order by n limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'all', (select count(*) from hits),
    'again', (select count(*) from hits where again),
    'quiet', (select count(*) from hits where quiet),
    'rows', coalesce((
      select jsonb_agg((to_jsonb(g) - 'n' - 'again' - 'quiet') || jsonb_build_object('campaign', public.crm_came_from(g.channel_id, g.customer_key, g.conversation_id)) order by g.n)
        from page g), '[]'));
$$;

-- The last thing each of these people wrote, for the list on Home.
create or replace function public.crm_last_lines(p_conversations uuid[])
returns table (conversation_id uuid, line text, line_file text)
language sql stable security invoker set search_path = public as $$
  select x.id, l.line, l.file
    from unnest(p_conversations[1:50]) as x(id)
    join lateral (
      select left(m.body, 160) as line, case when m.extra ? 'deleted' then 'deleted' else m.attachments -> 0 ->> 'type' end as file
        from public.messages m where m.conversation_id = x.id and m.direction = 'in' order by m.sent_at desc limit 1) l on true;
$$;

revoke all on function
  public.crm_people_board(uuid, jsonb, text, text, integer, integer), public.crm_came_from(uuid, text, uuid),
  public.crm_buyers(uuid, text, text, text, text, integer, integer), public.crm_last_lines(uuid[])
  from public, anon, authenticated;
grant execute on function
  public.crm_people_board(uuid, jsonb, text, text, integer, integer), public.crm_came_from(uuid, text, uuid),
  public.crm_buyers(uuid, text, text, text, text, integer, integer), public.crm_last_lines(uuid[])
  to authenticated, service_role;

notify pgrst, 'reload schema';
