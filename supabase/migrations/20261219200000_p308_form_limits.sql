-- P308 · Link forms: a response limit and an open/close time.
--
-- The settings live in the form block's data, like its questions (no new
-- columns):
--   link_blocks.data.limit    the most responses the form takes in all
--   link_blocks.data.opens    when it starts taking answers (ISO time)
--   link_blocks.data.closes   when it stops (ISO time)
--
-- link_form_respond() saves one response only while the form is open and
-- under its limit. It holds a lock per form for the rest of the
-- transaction, so parallel sends are counted one after another and the
-- limit can't be passed. The web app's submit route calls it (service
-- role) with the limit and times from the live release.
--
-- Returns 'ok' (saved), 'soon' (not open yet), 'closed' (past its close
-- time) or 'full' (limit reached); nothing is saved unless it is 'ok'.
--
-- Plain Postgres. Apply before deploying the web app that calls it.

create or replace function public.link_form_respond(
  p_workspace uuid,
  p_page uuid,
  p_block uuid,
  p_answers jsonb,
  p_visitor text,
  p_country text,
  p_limit integer,
  p_opens timestamptz,
  p_closes timestamptz
)
returns text language plpgsql volatile set search_path = public as $$
declare
  taken bigint;
begin
  if p_opens is not null and now() < p_opens then
    return 'soon';
  end if;
  if p_closes is not null and now() >= p_closes then
    return 'closed';
  end if;
  if p_limit is not null then
    -- One send at a time per form until this transaction ends.
    perform pg_advisory_xact_lock(hashtextextended('link_form:' || p_block::text, 0));
    select count(*) into taken from public.link_form_responses where block_id = p_block;
    if taken >= p_limit then
      return 'full';
    end if;
  end if;
  insert into public.link_form_responses (workspace_id, page_id, block_id, answers, visitor, country)
  values (p_workspace, p_page, p_block, p_answers, p_visitor, p_country);
  return 'ok';
end $$;

revoke all on function public.link_form_respond(uuid, uuid, uuid, jsonb, text, text, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.link_form_respond(uuid, uuid, uuid, jsonb, text, text, integer, timestamptz, timestamptz) to service_role;

notify pgrst, 'reload schema';
