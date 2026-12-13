-- P214: human approval for MCP write actions.
--
-- Confirmation used to hand the agent a token it could redeem immediately, so
-- an agent could "confirm" its own destructive or public action. OAuth
-- connections now require the signed-in user to tap Approve in Sosial: the
-- agent gets an approval link + id, the row stays `pending`, and only a real
-- user session can flip it to `approved`. API keys keep the token round-trip
-- (headless automations, opted into by whoever minted the key).
--
-- status: pending (waiting for the user) | approved | denied. Rows are still
-- single-use and deleted when consumed. RLS stays service-role only; the
-- approval page authenticates the user separately.

alter table public.mcp_confirmations
  add column if not exists status text not null default 'pending',
  add column if not exists approved_by uuid references public.profiles (id) on delete set null,
  add column if not exists approved_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  alter table public.mcp_confirmations
    add constraint mcp_confirmations_status_check
    check (status in ('pending', 'approved', 'denied'));
exception
  when duplicate_object then null;
end $$;

create index if not exists mcp_confirmations_pending_idx
  on public.mcp_confirmations (workspace_id, expires_at)
  where status = 'pending';

comment on column public.mcp_confirmations.status is
  'pending = waiting for the user, approved/denied = user decision in Sosial.';
