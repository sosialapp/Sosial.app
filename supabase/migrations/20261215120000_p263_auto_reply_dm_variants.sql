-- P263 · Auto-reply DMs to commenters can rotate up to 5 responses, like the
-- public reply (dm_text + up to 4 extra dm_variants). The worker picks one
-- at random when a 'both' rule queues its private message.

alter table public.auto_reply_rules
  add column if not exists dm_variants text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_dm_variants_max') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_dm_variants_max check (coalesce(array_length(dm_variants, 1), 0) <= 4);
  end if;
end $$;

notify pgrst, 'reload schema';
