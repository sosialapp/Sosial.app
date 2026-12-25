-- P317 - Documents (PDF, ZIP...) as post media (Telegram).
begin;

alter table public.media_assets drop constraint if exists media_assets_kind_check;
alter table public.media_assets add constraint media_assets_kind_check
  check (kind in ('image', 'video', 'document'));

alter table public.api_temp_media drop constraint if exists api_temp_media_kind_check;
alter table public.api_temp_media add constraint api_temp_media_kind_check
  check (kind in ('image', 'video', 'document'));

commit;
