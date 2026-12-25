-- P306 · Zap chat.
--
-- People talk to Zap like a chat assistant. Zap reads the workspace (week
-- numbers, waiting items, schedule, rules, settings) and answers; anything it
-- would change comes back as a card in the chat (the same zap_actions
-- proposals as everywhere else, or a settings card to apply), so nothing
-- happens without a tap unless Autopilot already allows it.
--
--   zap_chats          one conversation, private to the person who started it
--   zap_chat_messages  'user' or 'zap' turns; cards = what Zap proposed
--   zap_runs.trigger   + 'chat' (its own cost line and daily cap)
--   job kind           + 'zap_chat_post' (the worker drafts posts asked for in
--                      chat with the same checks as the daily run)
-- Writes go through the web API with the service key after it checks the
-- person is an owner or admin of a workspace with Zap.

begin;

create table if not exists public.zap_chats (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'New chat' check (char_length(title) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists zap_chats_user_idx on public.zap_chats (workspace_id, user_id, updated_at desc);
alter table public.zap_chats enable row level security;
drop policy if exists zap_chats_read on public.zap_chats;
create policy zap_chats_read on public.zap_chats for select to authenticated
  using (user_id = auth.uid() and public.is_workspace_member(workspace_id));

create table if not exists public.zap_chat_messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.zap_chats (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  role text not null check (role in ('user', 'zap')),
  text text not null default '' check (char_length(text) <= 8000),
  cards jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists zap_chat_messages_chat_idx on public.zap_chat_messages (chat_id, created_at);
create index if not exists zap_chat_messages_ws_idx on public.zap_chat_messages (workspace_id, created_at desc) where role = 'user';
alter table public.zap_chat_messages enable row level security;
drop policy if exists zap_chat_messages_read on public.zap_chat_messages;
create policy zap_chat_messages_read on public.zap_chat_messages for select to authenticated
  using (exists (select 1 from public.zap_chats c where c.id = chat_id and c.user_id = auth.uid()
                 and public.is_workspace_member(c.workspace_id)));

-- Chat cost gets its own line (the 'manual' cap is for rule drafting and Try it).
alter table public.zap_runs drop constraint if exists zap_runs_trigger_check;
alter table public.zap_runs add constraint zap_runs_trigger_check
  check (trigger in ('comment', 'dm', 'calendar', 'daily', 'weekly', 'manual', 'chat'));

alter table public.job_queue drop constraint if exists job_queue_kind_check;
alter table public.job_queue add constraint job_queue_kind_check check (kind = any (array[
  'publish_target', 'refresh_token', 'snapshot_analytics', 'cleanup_media', 'send_invite', 'sync_avatars',
  'send_push', 'delete_post_target', 'sync_inbox', 'sync_comments', 'send_message', 'reply_comment',
  'meta_subscribe', 'moderate_comment', 'auto_reply', 'push_user', 'learn_bank', 'sync_channel_posts',
  'delete_channel_post', 'send_private_reply', 'start_conversation', 'sync_mentions', 'zap_daily',
  'cleanup_payg_post', 'deliver_webhook', 'zap_report', 'zap_chat_post']));

commit;
notify pgrst, 'reload schema';
