-- p232: Community search.
--
-- The search bar in Community (web and app) finds comments and DMs by a word
-- the owner types: comments.body / author_name and messages.body /
-- conversations.participant_name with ILIKE '%word%'. Trigram indexes keep
-- that fast once an inbox holds years of comments and messages.

create extension if not exists pg_trgm with schema extensions;

do $$
declare
  s text;
begin
  -- pg_trgm may already live in another schema on older installs.
  select n.nspname into s
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_trgm';

  execute format('create index if not exists comments_body_trgm on public.comments using gin (body %I.gin_trgm_ops)', s);
  execute format('create index if not exists comments_author_trgm on public.comments using gin (author_name %I.gin_trgm_ops)', s);
  execute format('create index if not exists messages_body_trgm on public.messages using gin (body %I.gin_trgm_ops)', s);
  execute format('create index if not exists conversations_participant_trgm on public.conversations using gin (participant_name %I.gin_trgm_ops)', s);
end;
$$;
