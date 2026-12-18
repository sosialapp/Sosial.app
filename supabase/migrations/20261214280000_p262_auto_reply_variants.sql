-- P262 · Auto-reply rules can carry up to 4 extra responses (5 in all with
-- reply_text). The worker picks one at random, preferring the ones this rule
-- used least recently, so replies do not all read the same.

alter table public.auto_reply_rules
  add column if not exists reply_variants text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_reply_variants_max') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_reply_variants_max check (coalesce(array_length(reply_variants, 1), 0) <= 4);
  end if;
end $$;

notify pgrst, 'reload schema';
