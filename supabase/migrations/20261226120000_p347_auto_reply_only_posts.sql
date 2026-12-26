-- P347 · An auto-reply rule can answer comments on chosen posts only.
--
-- only_posts holds the network's own post ids (channel_posts.external_id,
-- the same ids as comments.external_post_id). Empty means every post, so
-- existing rules keep working as they are. Messages ignore it.

alter table public.auto_reply_rules
  add column if not exists only_posts text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_only_posts_max') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_only_posts_max check (cardinality(only_posts) <= 50);
  end if;
end $$;

-- Chosen posts belong to one channel. An app that does not know this column
-- yet can still move a rule to another channel: without this the rule would
-- wait for posts that channel does not have and never answer.
create or replace function public.auto_reply_rules_posts_follow_channel()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.channel_id is null
     or (new.channel_id is distinct from old.channel_id and new.only_posts = old.only_posts) then
    new.only_posts := '{}';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_auto_reply_rules_posts on public.auto_reply_rules;
create trigger trg_auto_reply_rules_posts
  before update on public.auto_reply_rules
  for each row execute function public.auto_reply_rules_posts_follow_channel();

notify pgrst, 'reload schema';
