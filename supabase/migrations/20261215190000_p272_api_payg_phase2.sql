-- P272 - index for PAYG per-key rate-limit checks.
begin;

create index if not exists api_ledger_key_time_idx
  on public.api_ledger_entries (api_key_id, created_at desc)
  where api_key_id is not null;

commit;

notify pgrst, 'reload schema';
