-- P351: Solo connects 10 channels (was 6). Only used with paid plans on.
--
-- Solo owners with channels paused because of the old limit get them back by
-- themselves on the next check (p346), oldest first. Safe to run twice.

begin;
update public.plan_limits set channels = 10 where plan = 'solo' and channels < 10;
commit;
