-- p247 · Finish a channel connect that came back in another browser.
--
-- On a phone, a network's consent page can hand the user to its own app or
-- in-app browser (TikTok, Instagram). The return then lands in a browser
-- with no Sosial login and no flow cookie, so the connect died without a
-- trace: connect_events showed a "start" and nothing after it.
--
-- Now that landing parks the network's answer here under the flow's state
-- (an unguessable nonce) and tells the user to switch back. The browser that
-- started the connect, which holds the matching flow cookie and the user's
-- session, collects it with take_oauth_return() and finishes as usual.
--
-- Rows keep no tokens: the short-lived code is cleared once taken, and every
-- row is purged after a day. taken_at stays for the funnel report.

begin;

create table if not exists public.oauth_returns (
  state text primary key check (char_length(state) between 16 and 100),
  provider text check (provider is null or char_length(provider) <= 30),
  code text check (code is null or char_length(code) <= 2000),
  error text check (error is null or char_length(error) <= 300),
  -- the landing browser: phone or desktop, and which in-app browser if any
  device text check (device is null or char_length(device) <= 60),
  created_at timestamptz not null default now(),
  taken_at timestamptz,
  taken_by uuid references auth.users (id) on delete set null
);

create index if not exists oauth_returns_created_idx on public.oauth_returns (created_at);

alter table public.oauth_returns enable row level security;
-- No policies: written by stash_oauth_return(), read by take_oauth_return().

/**
 * Called by the OAuth callback when it lands without a flow cookie. Anyone
 * can call it (that browser has no login), so it only accepts well-formed
 * values and the first answer for a state wins.
 */
create or replace function public.stash_oauth_return(
  p_state text,
  p_provider text default null,
  p_code text default null,
  p_error text default null,
  p_device text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows int;
begin
  if p_state is null or p_state !~ '^[A-Za-z0-9_-]{16,100}$' then return false; end if;
  if p_code is null and p_error is null then return false; end if;
  delete from public.oauth_returns where created_at < now() - interval '1 day';
  insert into public.oauth_returns (state, provider, code, error, device)
  values (
    p_state,
    left(p_provider, 30),
    left(p_code, 2000),
    left(p_error, 300),
    left(p_device, 60)
  )
  on conflict (state) do nothing;
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

/**
 * The starting browser collects the parked answer for its own flow (it knows
 * the state from its flow cookie). One use, within 15 minutes.
 */
create or replace function public.take_oauth_return(p_state text)
returns table (provider text, code text, error text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_user uuid := auth.uid();
  v_row public.oauth_returns%rowtype;
begin
  if v_user is null or p_state is null then return; end if;
  select * into v_row
    from public.oauth_returns r
   where r.state = p_state
     and r.taken_at is null
     and r.created_at > now() - interval '15 minutes'
   for update;
  if not found then return; end if;
  update public.oauth_returns
     set taken_at = now(), taken_by = v_user, code = null
   where state = p_state;
  provider := v_row.provider;
  code := v_row.code;
  error := v_row.error;
  return next;
end;
$$;

revoke all on function public.stash_oauth_return(text, text, text, text, text) from public;
grant execute on function public.stash_oauth_return(text, text, text, text, text) to anon, authenticated, service_role;
revoke all on function public.take_oauth_return(text) from public, anon;
grant execute on function public.take_oauth_return(text) to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
