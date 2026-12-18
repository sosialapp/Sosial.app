-- p246 · When each user was last seen, for the "Welcome back" card.
--
-- Users stay signed in for months, so auth.users.last_sign_in_at says little
-- about when someone last opened Sosial. The web app (each full page load)
-- and the phone app (each launch and return to the foreground) call
-- mark_seen(), which records now and hands back the visit before it. A gap
-- of 14 days or more shows the "Welcome back" card once.
--
-- Backfilled with the best guess available today (last sign-in, last token
-- refresh, sign-up), the same "last seen" the funnel report uses, so people
-- who are away right now get the card when they come back.

begin;

create table if not exists public.user_presence (
  user_id uuid primary key references auth.users (id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

alter table public.user_presence enable row level security;
-- No policies: written and read only through mark_seen().

insert into public.user_presence (user_id, last_seen_at)
select u.id, greatest(u.last_sign_in_at, s.last_refresh, u.created_at)
from auth.users u
left join (
  select user_id, max(greatest(refreshed_at, updated_at, created_at)) as last_refresh
  from auth.sessions
  group by user_id
) s on s.user_id = u.id
on conflict (user_id) do nothing;

/**
 * Records a visit by the caller and returns the one before it (null on the
 * very first). Writes at most every 5 minutes, so page loads stay cheap; a
 * visit inside that window gets back the same recent time, never a gap.
 */
create or replace function public.mark_seen()
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_prev timestamptz;
begin
  if v_user is null then return null; end if;
  select last_seen_at into v_prev from public.user_presence where user_id = v_user;
  if v_prev is null then
    insert into public.user_presence (user_id, last_seen_at) values (v_user, now())
    on conflict (user_id) do update set last_seen_at = now();
  elsif v_prev < now() - interval '5 minutes' then
    update public.user_presence set last_seen_at = now() where user_id = v_user;
  end if;
  return v_prev;
end;
$$;

revoke all on function public.mark_seen() from public, anon;
grant execute on function public.mark_seen() to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
