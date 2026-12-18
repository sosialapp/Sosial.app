-- P292 - TikTok Business channel provider.
-- Separate from the developer-lane tiktok provider so OAuth, tokens, inbox,
-- comments and analytics never mix the two.
alter type provider_key add value if not exists 'tiktok_business';
