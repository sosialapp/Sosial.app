-- P257 · Posting mode per API key / AI connection.
--   auto     the AI posts, schedules, replies and DMs on its own (default)
--   approve  new posts wait in Sosial's Approvals queue; other public actions
--            (schedule, edit, reply, DM) need an Approve tap in Sosial
--   draft    the AI only makes drafts; nothing public goes out
-- OAuth keys rotate on every refresh, so the mode also lives on the code and
-- the grant and is copied onto each new key.

alter table public.workspace_api_keys
  add column if not exists posting_mode text not null default 'auto';
alter table public.oauth_codes
  add column if not exists posting_mode text not null default 'auto';
alter table public.oauth_grants
  add column if not exists posting_mode text not null default 'auto';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'workspace_api_keys_posting_mode_chk') then
    alter table public.workspace_api_keys
      add constraint workspace_api_keys_posting_mode_chk check (posting_mode in ('auto', 'approve', 'draft'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'oauth_codes_posting_mode_chk') then
    alter table public.oauth_codes
      add constraint oauth_codes_posting_mode_chk check (posting_mode in ('auto', 'approve', 'draft'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'oauth_grants_posting_mode_chk') then
    alter table public.oauth_grants
      add constraint oauth_grants_posting_mode_chk check (posting_mode in ('auto', 'approve', 'draft'));
  end if;
end $$;

-- Full control for AI connections: existing OAuth connections pick up the
-- analytics, DM and bank scopes on their next call, no reconnect needed.
update public.oauth_grants
set scopes = array['posts:read','posts:write','posts:schedule','posts:delete','channels:read','media:read','analytics:read','comments:read','comments:write','messages:read','messages:write','bank:read','bank:write'];
update public.workspace_api_keys k
set scopes = array['posts:read','posts:write','posts:schedule','posts:delete','channels:read','media:read','analytics:read','comments:read','comments:write','messages:read','messages:write','bank:read','bank:write']
from public.oauth_grants g
where g.key_id = k.id;
