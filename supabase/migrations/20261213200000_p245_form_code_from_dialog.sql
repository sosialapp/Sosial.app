-- p245 · A new form keeps the link its create dialog showed.
--
-- p242 made every form's code in this trigger, after the form was created,
-- so the create dialog could only say "<site>/f/random code". The web app
-- now makes the code in the browser (lib/linkPage randomFormCode) and shows
-- the real link before the form exists. On insert the trigger keeps that code
-- when it is well formed (eight letters and digits) and no other page has it;
-- anything else, or no code at all, gets one made here as before. Updates
-- still can never change a code.

begin;

create or replace function public.link_page_form_code()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.form_code is null
       or new.form_code !~ '^[A-Za-z0-9]{8}$'
       or exists (select 1 from public.link_pages p where p.form_code = new.form_code) then
      new.form_code := public.link_form_code();
    end if;
  else
    new.form_code := old.form_code;
  end if;
  return new;
end $$;

revoke all on function public.link_page_form_code() from public, anon, authenticated;

commit;
