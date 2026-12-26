-- P350 · Link pages: sliding banners.
--
--   link_blocks.kind = 'banner' with
--   link_blocks.data  { look: 'slides', slides: [{ media_id, title?, url? }],
--                       auto?, cta?, pin? }
--
-- Several pictures visitors swipe through, each with its own words and link.
-- Clicks go through the click redirect with the slide's index, like a
-- collection's items. The data is validated by the app (lib/linkBlocks.ts);
-- here each slide's picture must be the workspace's own file and its link,
-- when it has one, a web link.
--
-- No new block kind, columns or document version. The trigger itself is
-- unchanged (p192); only its function is replaced.

-- Same as p192, plus the slide checks.
create or replace function public.link_block_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_item jsonb;
begin
  if not exists (select 1 from public.link_pages p where p.id = new.page_id and p.workspace_id = new.workspace_id) then
    raise exception 'page_mismatch: that page belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.media_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.media_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  if new.media2_id is not null and not exists (
    select 1 from public.media_assets m where m.id = new.media2_id and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  -- An icon picture (p188) must be this workspace's file too.
  if new.style -> 'icon' ->> 'media_id' is not null and not exists (
    select 1 from public.media_assets m
    where m.id::text = new.style -> 'icon' ->> 'media_id' and m.workspace_id = new.workspace_id
  ) then
    raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
  end if;
  -- A collection's products (p192): web links, and photos from this workspace.
  if new.kind = 'collection' and jsonb_typeof(new.data -> 'items') = 'array' then
    for v_item in select * from jsonb_array_elements(new.data -> 'items') loop
      if coalesce(v_item ->> 'url', '') !~* '^https?://' or char_length(v_item ->> 'url') > 2000 then
        raise exception 'url_check: product links must start with http:// or https://' using errcode = 'check_violation';
      end if;
      if v_item ->> 'media_id' is not null and not exists (
        select 1 from public.media_assets m
        where m.id::text = v_item ->> 'media_id' and m.workspace_id = new.workspace_id
      ) then
        raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
      end if;
    end loop;
  end if;
  -- A sliding banner's slides (p350): pictures from this workspace, links optional.
  if new.kind = 'banner' and jsonb_typeof(new.data -> 'slides') = 'array' then
    for v_item in select * from jsonb_array_elements(new.data -> 'slides') loop
      if v_item ->> 'url' is not null and (v_item ->> 'url' !~* '^https?://' or char_length(v_item ->> 'url') > 2000) then
        raise exception 'url_check: slide links must start with http:// or https://' using errcode = 'check_violation';
      end if;
      if not exists (
        select 1 from public.media_assets m
        where m.id::text = v_item ->> 'media_id' and m.workspace_id = new.workspace_id
      ) then
        raise exception 'media_mismatch: that file belongs to another workspace' using errcode = 'check_violation';
      end if;
    end loop;
  end if;
  if new.kind = 'dropdown' and jsonb_typeof(new.data -> 'links') = 'array' then
    for v_item in select * from jsonb_array_elements(new.data -> 'links') loop
      if coalesce(v_item ->> 'url', '') !~* '^https?://' or char_length(v_item ->> 'url') > 2000 then
        raise exception 'url_check: dropdown links must start with http:// or https://' using errcode = 'check_violation';
      end if;
    end loop;
  end if;
  return new;
end $$;
