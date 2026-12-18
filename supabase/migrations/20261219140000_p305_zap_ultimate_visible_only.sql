-- P305 · Only Ultimate sees Zap (decision 2026-12-19).
--
-- The free preview (p304) showed Zap to workspaces on other plans. It is now
-- off by default: preview_cap 0 makes zap_preview_ok() false everywhere, so
-- zap_nav() is 'off' and the menu, page and worker preview stay hidden for
-- every plan without Zap. Turn it back on from /admin/zap when Zap opens to
-- more plans.

begin;
alter table public.zap_config alter column preview_cap set default 0;
update public.zap_config set preview_cap = 0, updated_at = now() where id;
commit;
