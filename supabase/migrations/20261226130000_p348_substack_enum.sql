-- P348 · Substack channel provider. Alone in its file: a new enum value can
-- only be used after the transaction that added it is committed.
alter type provider_key add value if not exists 'substack';
