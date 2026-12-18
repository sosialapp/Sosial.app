-- P261 · "Both" auto-replies get their own DM text and DM timing.
--
-- dm_text            the private message sent to the commenter when a rule
--                    answers comments by DM or both. Null on older rules: the
--                    worker falls back to reply_text.
-- dm_delay_seconds   wait before the DM goes out. Null: same as delay_seconds.

alter table public.auto_reply_rules
  add column if not exists dm_text text,
  add column if not exists dm_delay_seconds integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_dm_text_len') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_dm_text_len check (dm_text is null or length(dm_text) <= 5000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'auto_reply_rules_dm_delay_range') then
    alter table public.auto_reply_rules
      add constraint auto_reply_rules_dm_delay_range check (dm_delay_seconds is null or dm_delay_seconds between 0 and 3600);
  end if;
end $$;
