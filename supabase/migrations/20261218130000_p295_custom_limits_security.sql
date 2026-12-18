-- P295 · Custom limits security tightening
--
-- channel_total_limit has no membership guard of its own (callers such as
-- channel_pool and triggers check access). It is only used inside the
-- database and by trusted service code, so authenticated clients do not need
-- direct execute on it. Removing that grant keeps effective channel caps
-- behind channel_pool / workspace_limits.

revoke all on function public.channel_total_limit(uuid) from public, anon, authenticated;
grant execute on function public.channel_total_limit(uuid) to service_role;
