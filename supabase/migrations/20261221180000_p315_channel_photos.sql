-- P315 - Telegram channel photos without the bot token.
--
-- Telegram's own photo links contain the bot's token, and they were saved in
-- connected_channels.metadata.avatar, which every member of the workspace can
-- read. The worker now saves a copy of the photo in a public bucket and links
-- to that. The trigger keeps token links out whoever sends them (older clients
-- still do), and the update removes the ones already saved.
begin;

insert into storage.buckets (id, name, public, file_size_limit)
values ('channel-avatars', 'channel-avatars', true, 5242880)
on conflict (id) do update set public = true;

create or replace function public.strip_token_avatar()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_old text;
begin
  if new.metadata ->> 'avatar' ilike '%api.telegram.org/file/bot%' then
    new.metadata := new.metadata - 'avatar';
    -- A link that is fine stays when only a bad one was sent.
    if tg_op = 'UPDATE' then
      v_old := old.metadata ->> 'avatar';
      if v_old is not null and v_old not ilike '%api.telegram.org/file/bot%' then
        new.metadata := new.metadata || jsonb_build_object('avatar', v_old);
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.strip_token_avatar() from public, anon, authenticated;

drop trigger if exists connected_channels_strip_token_avatar on public.connected_channels;
create trigger connected_channels_strip_token_avatar
  before insert or update of metadata on public.connected_channels
  for each row execute function public.strip_token_avatar();

update public.connected_channels
   set metadata = metadata - 'avatar'
 where metadata ->> 'avatar' ilike '%api.telegram.org/file/bot%';

commit;
