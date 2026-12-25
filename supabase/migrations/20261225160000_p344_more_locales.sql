-- p344_more_locales: Malay, Indonesian, Thai and Vietnamese as a saved language.
-- Malay was offered on the site but refused here, so it never saved to the profile.
alter table public.profiles drop constraint if exists profiles_locale_check;
alter table public.profiles add constraint profiles_locale_check
  check (locale in ('en','es','fr','de','ja','ko','zh','ms','id','th','vi'));
