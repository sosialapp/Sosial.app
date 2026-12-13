-- P209 · Link pages: a countdown block.
--
--   link_blocks.kind = 'countdown'   a timer to a launch, a sale or a live
--     title / subtitle    words above the timer (optional)
--     url                 an optional button link under it
--     data.ends           when it ends (ISO time)
--     data.timer          its look: cards | flip | ring | minimal | pill | bold
--     data.done / after / cta   the message when it's over (or hide it), the button's words
--
-- The app validates block data (lib/linkBlocks.ts). Builds on p208 (form,
-- map). Apply before deploying the web app that can create countdown blocks.

alter table public.link_blocks drop constraint if exists link_blocks_kind_check;
alter table public.link_blocks add constraint link_blocks_kind_check
  check (kind in ('link', 'product', 'embed', 'header', 'social', 'faq', 'dropdown', 'flip', 'banner', 'video', 'collection', 'image', 'form', 'map', 'countdown'));

notify pgrst, 'reload schema';
