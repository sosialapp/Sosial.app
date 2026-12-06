-- Sosial self-hosted: one-time database settings, run by setup.sh after the
-- migrations (safe to run again). psql variables:
--   :'edge_base'   base URL the database uses to call edge functions
--   :'cron_token'  shared secret the scheduled jobs send (DORMANCY_TOKEN)
--   :'self_hosted' 1 = every workspace gets every feature, 0 = Stripe billing

\set ON_ERROR_STOP on

-- 1. Billing mode. Self-hosted (the default): every workspace gets every
-- feature. SOSIAL_SELF_HOSTED=0: plans and limits come from Stripe.
insert into private.integration_keys (name, value)
values ('self_hosted', case when :'self_hosted' = '0' then 'false' else 'true' end)
on conflict (name) do update set value = excluded.value;

-- 2. Where scheduled jobs reach the edge functions, and the token they send.
insert into private.integration_keys (name, value) values ('edge_base_url', rtrim(:'edge_base', '/'))
on conflict (name) do update set value = excluded.value;
insert into private.integration_keys (name, value) values ('dormancy_token', :'cron_token')
on conflict (name) do update set value = excluded.value;

-- 3. The schedule the migration set up (publishing, inbox sync, stats, cleanup).
select jobname, schedule from cron.job order by jobname;
