-- P253 · Real Instagram links on sent posts.
--
-- The worker saved Instagram posts as instagram.com/p/<media id>/, which
-- goes nowhere: Instagram links use a short code. New posts now store the
-- permalink Graph returns. Older ones take it from the account's post list
-- (channel_posts.url), where the same media id already has the real link.

update public.post_targets t
   set remote_url = cp.url
  from public.channel_posts cp
 where t.provider = 'instagram'
   and t.remote_url ~ '^https://www\.instagram\.com/p/[0-9]+/$'
   and cp.channel_id = t.channel_id
   and cp.external_id = t.remote_id
   and cp.url ~ '^https://(www\.)?instagram\.com/';
