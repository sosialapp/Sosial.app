-- P269 — Short-link click sources.
--
-- A click can say where it came from without storing the visitor or the full
-- referrer URL:
--   * ?utm_source= on the short link wins (fb -> facebook, ig -> instagram...)
--   * otherwise the Referer host becomes a friendly bucket (Facebook, Google,
--     Instagram, WhatsApp, Direct when no referrer is sent, or the hostname).
--   * bots (p_count = false) still do not count at all.
-- source_counts is a small jsonb map { "facebook": 3, "google": 1, "direct": 2 }
-- shown next to the total clicks in the mobile shortener. Existing rows start
-- empty; new clicks fill the map.

begin;

alter table public.short_links
  add column if not exists source_counts jsonb not null default '{}'::jsonb;

-- Three-argument form: code, count?, source. Kept separate from the older
-- two-argument function so an in-flight web deploy never breaks.
create or replace function public.short_link_open(
  p_code text,
  p_count boolean,
  p_source text
)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_target text;
  v_source text;
begin
  if p_code !~ '^[A-Za-z0-9]{7}$' then
    return null;
  end if;
  v_source := lower(btrim(coalesce(p_source, '')));
  if v_source = '' then
    v_source := 'direct';
  end if;
  v_source := left(v_source, 60);
  if p_count then
    update public.short_links
       set clicks = clicks + 1,
           last_clicked_at = now(),
           source_counts = jsonb_set(
             coalesce(source_counts, '{}'::jsonb),
             array[v_source],
             to_jsonb(coalesce((source_counts ->> v_source)::int, 0) + 1),
             true
           )
     where code = p_code
     returning target into v_target;
  else
    select target into v_target from public.short_links where code = p_code;
  end if;
  return v_target;
end $$;

-- Back-compat two-argument form: old callers count as direct.
create or replace function public.short_link_open(
  p_code text,
  p_count boolean default true
)
returns text
language sql security definer set search_path = public as $$
  select public.short_link_open(p_code, p_count, 'direct');
$$;

revoke all on function public.short_link_open(text, boolean, text) from public, anon, authenticated;
revoke all on function public.short_link_open(text, boolean) from public, anon, authenticated;
grant execute on function public.short_link_open(text, boolean, text) to service_role;
grant execute on function public.short_link_open(text, boolean) to service_role;

commit;

notify pgrst, 'reload schema';
