-- P225 · Link-in-bio dashboard: every page's views and clicks in one call.
--
-- The dashboard (web /link-page, the app's Profile link home) lists all of a
-- workspace's pages with their recent numbers. One query per page would be up
-- to 50 round trips on Business, so this returns them together. Invoker
-- rights: RLS (link_events_member_read) keeps it to the caller's own pages.
-- Uses link_events_page_idx (page_id, created_at desc).

create or replace function public.link_pages_overview(p_workspace_id uuid, p_days integer)
returns table (page_id uuid, views bigint, clicks bigint)
language sql stable security invoker set search_path = public as $$
  select p.id,
         count(e.*) filter (where e.kind = 'view'),
         count(e.*) filter (where e.kind = 'click')
  from public.link_pages p
  left join public.link_events e
    on e.page_id = p.id
   and e.created_at > now() - make_interval(days => greatest(1, least(p_days, 366)))
  where p.workspace_id = p_workspace_id
  group by p.id;
$$;

grant execute on function public.link_pages_overview(uuid, integer) to authenticated;
