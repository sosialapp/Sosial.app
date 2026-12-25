-- P321: a LinkedIn channel that posts as a Company Page shows the Page's name.
--
-- The login is always a person, so display_name held the person's name even
-- when posts went to a Page (metadata.liOrgId). Every screen, the API and MCP
-- read display_name, so the swap happens here once: Page picked = Page name,
-- back to the profile = the person's name again. The person's name is kept in
-- metadata.liPersonName, and a reconnect (which writes the person's name
-- again) does not undo the swap.
begin;

create or replace function public.linkedin_page_display_name()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  v_org_id text := btrim(coalesce(new.metadata->>'liOrgId', ''));
  v_org text := btrim(coalesce(new.metadata->>'liOrgName', ''));
  v_old_org text := '';
  v_person text := btrim(coalesce(new.metadata->>'liPersonName', ''));
  v_name text := btrim(coalesce(new.display_name, ''));
begin
  if tg_op = 'UPDATE' then
    v_old_org := btrim(coalesce(old.metadata->>'liOrgName', ''));
    if v_person = '' then
      v_person := btrim(coalesce(old.metadata->>'liPersonName', ''));
    end if;
  end if;

  -- Any incoming name that is not a Page's is the person's own.
  if v_name <> '' and v_name <> v_org and v_name <> v_old_org then
    v_person := v_name;
  end if;
  if v_person <> '' then
    new.metadata := coalesce(new.metadata, '{}'::jsonb) || jsonb_build_object('liPersonName', v_person);
  end if;

  if v_org_id <> '' and v_org <> '' then
    new.display_name := v_org;
  elsif v_person <> '' then
    new.display_name := v_person;
  end if;
  return new;
end;
$function$;

drop trigger if exists connected_channels_linkedin_name on public.connected_channels;
create trigger connected_channels_linkedin_name
  before insert or update of display_name, metadata on public.connected_channels
  for each row when (new.provider = 'linkedin')
  execute function public.linkedin_page_display_name();

-- Channels already posting as a Page.
update public.connected_channels
   set display_name = display_name
 where provider = 'linkedin'
   and coalesce(metadata->>'liOrgId', '') <> '';

commit;
