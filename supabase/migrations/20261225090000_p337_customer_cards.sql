-- p337: customer cards in Messages. Every person who writes to a channel gets
-- a stage, a follow-up time, an assignee and notes. Also: who is waiting for
-- a reply, kept on the conversation. Additive.
--
-- Ultimate only for now (crm_allowed). Losing Ultimate hides the cards; they
-- are kept and come back after an upgrade.

-- The owner's plan decides. Self-hosted mode counts as Ultimate.
create or replace function public.crm_allowed(p_workspace uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.owner_plan((select owner_id from public.workspaces where id = p_workspace)) = 'ultimate', false);
$$;

-- ------------------------------------------------------ who may use a channel

-- Owners, admins and people with all channels: every channel. Everyone else:
-- the networks or accounts they were given in Team.
create or replace function public.member_can_use_channel(p_user uuid, p_channel uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
      from public.connected_channels c
      join public.workspace_members m on m.workspace_id = c.workspace_id
     where c.id = p_channel and m.user_id = p_user and m.status = 'active'
       and (m.role in ('owner', 'admin') or m.all_channels
            or exists (select 1 from public.member_channel_grants g
                        where g.member_id = m.id and g.provider::text = c.provider::text)
            or exists (select 1 from public.member_account_grants a
                        where a.member_id = m.id and a.channel_id = c.id))
  );
$$;

create or replace function public.can_use_channel(p_channel uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.member_can_use_channel(auth.uid(), p_channel);
$$;

-- --------------------------------------------------- waiting for a reply

-- customer_key: one person on one channel. A few old chats have no person id,
-- so those use the chat itself.
-- customer_key is a generated column, and conversations is in the realtime
-- publication with its full row. PostgreSQL 18 and newer refuse updates then,
-- unless generated columns are published too. Older versions don't have this.
do $$
begin
  if current_setting('server_version_num')::int >= 180000
     and exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'alter publication supabase_realtime set (publish_generated_columns = stored)';
  end if;
end $$;

alter table public.conversations
  add column if not exists last_in_at timestamptz,
  add column if not exists last_out_at timestamptz,
  add column if not exists handled_at timestamptz,
  add column if not exists waiting_since timestamptz,
  add column if not exists customer_key text
    generated always as (coalesce(participant_external_id, id::text)) stored;

create index if not exists conversations_waiting
  on public.conversations (workspace_id, waiting_since) where waiting_since is not null;
create index if not exists conversations_customer
  on public.conversations (channel_id, customer_key);

-- waiting_since is the first message we have not answered (or marked as not
-- needing an answer).
create or replace function public.refresh_conversation_reply_state(p_ids uuid[])
returns void
language sql security definer set search_path = public as $$
  update public.conversations c
     set last_in_at = s.last_in, last_out_at = s.last_out, waiting_since = s.waiting
    from (
      select t.id, t.last_in, t.last_out,
             (select min(m.sent_at) from public.messages m
               where m.conversation_id = t.id and m.direction = 'in'
                 and m.sent_at > coalesce(greatest(t.last_out, t.handled_at), '-infinity'::timestamptz)) as waiting
        from (
          select cv.id, cv.handled_at,
                 (select max(m.sent_at) from public.messages m where m.conversation_id = cv.id and m.direction = 'in') as last_in,
                 (select max(m.sent_at) from public.messages m where m.conversation_id = cv.id and m.direction = 'out') as last_out
            from public.conversations cv
           where cv.id = any(p_ids)
        ) t
    ) s
   where c.id = s.id
     and (c.last_in_at, c.last_out_at, c.waiting_since) is distinct from (s.last_in, s.last_out, s.waiting);
$$;

create or replace function public.messages_reply_state()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_ids uuid[];
begin
  select array_agg(distinct conversation_id) into v_ids from added;
  if v_ids is not null then
    perform public.refresh_conversation_reply_state(v_ids);
  end if;
  return null;
end $$;

drop trigger if exists messages_reply_state on public.messages;
create trigger messages_reply_state
  after insert on public.messages
  referencing new table as added
  for each statement execute function public.messages_reply_state();

select public.refresh_conversation_reply_state(array(select id from public.conversations));

-- ------------------------------------------------------------------ tables

create table if not exists public.customer_cards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid not null references public.connected_channels(id) on delete cascade,
  customer_key text not null,
  stage text not null default 'new' check (stage in ('new', 'interested', 'customer', 'closed')),
  follow_up_at timestamptz,
  assigned_to uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (channel_id, customer_key)
);
create index if not exists customer_cards_follow_up
  on public.customer_cards (workspace_id, follow_up_at) where follow_up_at is not null;
create index if not exists customer_cards_assigned
  on public.customer_cards (workspace_id, assigned_to) where assigned_to is not null;

create table if not exists public.customer_notes (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references public.customer_cards(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists customer_notes_card on public.customer_notes (card_id, created_at desc);

alter table public.customer_cards enable row level security;
alter table public.customer_notes enable row level security;

drop policy if exists customer_cards_read on public.customer_cards;
create policy customer_cards_read on public.customer_cards
  for select to authenticated using (public.can_use_channel(channel_id) and public.crm_allowed(workspace_id));
drop policy if exists customer_notes_read on public.customer_notes;
create policy customer_notes_read on public.customer_notes
  for select to authenticated using (
    exists (select 1 from public.customer_cards c where c.id = card_id));

-- Reading only. Every change goes through the functions below.
revoke all on public.customer_cards, public.customer_notes from public, anon, authenticated;
grant select on public.customer_cards, public.customer_notes to authenticated;
grant all on public.customer_cards, public.customer_notes to service_role;

-- ----------------------------------------------------------------- changes

create or replace function public.customer_card_for(p_conversation uuid)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.conversations;
  v_id uuid;
begin
  select * into v from public.conversations where id = p_conversation;
  if v.id is null or not public.can_use_channel(v.channel_id) then
    raise exception 'You do not have access to this chat.' using errcode = '42501';
  end if;
  if not public.crm_allowed(v.workspace_id) then
    raise exception 'Customer cards are part of the Ultimate plan.' using errcode = '42501';
  end if;
  insert into public.customer_cards (workspace_id, channel_id, customer_key, updated_by)
  values (v.workspace_id, v.channel_id, v.customer_key, auth.uid())
  on conflict (channel_id, customer_key) do nothing;
  select id into v_id from public.customer_cards
   where channel_id = v.channel_id and customer_key = v.customer_key;
  return v_id;
end $$;

-- p_changes holds only what changed: stage, follow_up_at, assigned_to. So two
-- people changing different things never undo each other.
create or replace function public.save_customer_card(p_conversation uuid, p_changes jsonb)
returns public.customer_cards
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v public.customer_cards;
  v_who uuid;
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'object'
     or not (p_changes ?| array['stage', 'follow_up_at', 'assigned_to']) then
    raise exception 'Nothing to save.' using errcode = '22023';
  end if;
  if p_changes ? 'stage'
     and coalesce(p_changes ->> 'stage', '') not in ('new', 'interested', 'customer', 'closed') then
    raise exception 'Unknown stage.' using errcode = '22023';
  end if;
  v_id := public.customer_card_for(p_conversation);
  select * into v from public.customer_cards where id = v_id for update;
  if p_changes ? 'assigned_to' then
    v_who := nullif(p_changes ->> 'assigned_to', '')::uuid;
    if v_who is not null and not public.member_can_use_channel(v_who, v.channel_id) then
      raise exception 'That person cannot use this channel.' using errcode = '22023';
    end if;
  end if;
  update public.customer_cards set
    stage = case when p_changes ? 'stage' then p_changes ->> 'stage' else stage end,
    follow_up_at = case when p_changes ? 'follow_up_at'
                        then nullif(p_changes ->> 'follow_up_at', '')::timestamptz else follow_up_at end,
    assigned_to = case when p_changes ? 'assigned_to' then v_who else assigned_to end,
    updated_by = auth.uid(),
    updated_at = now()
  where id = v_id
  returning * into v;
  return v;
end $$;

create or replace function public.add_customer_note(p_conversation uuid, p_body text)
returns public.customer_notes
language plpgsql security definer set search_path = public as $$
declare
  v public.customer_notes;
  v_body text := btrim(coalesce(p_body, ''), E' \n\r\t');
begin
  if v_body = '' or char_length(v_body) > 2000 then
    raise exception 'Write a note of up to 2000 characters.' using errcode = '22023';
  end if;
  insert into public.customer_notes (card_id, author_id, body)
  values (public.customer_card_for(p_conversation), auth.uid(), v_body)
  returning * into v;
  return v;
end $$;

-- Your own note, or any note for owners and admins.
create or replace function public.delete_customer_note(p_note uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.customer_notes n
   using public.customer_cards c
   where n.id = p_note and c.id = n.card_id
     and public.can_use_channel(c.channel_id)
     and (n.author_id = auth.uid()
          or public.workspace_role(c.workspace_id) in ('owner', 'admin'));
  if not found then
    raise exception 'You can only delete your own notes.' using errcode = '42501';
  end if;
end $$;

-- "Thanks!" needs no answer: take the chat off the waiting list until the
-- customer writes again.
create or replace function public.mark_no_reply_needed(p_conversation uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.conversations c
                  where c.id = p_conversation and public.can_use_channel(c.channel_id)
                    and public.crm_allowed(c.workspace_id)) then
    raise exception 'You do not have access to this chat.' using errcode = '42501';
  end if;
  -- The last message, not the clock: one that arrives this second still counts.
  update public.conversations set handled_at = last_in_at where id = p_conversation;
  perform public.refresh_conversation_reply_state(array[p_conversation]);
end $$;

-- ------------------------------------------------------------------- lists

-- How long after the customer's last message a network lets us answer.
create or replace function public.reply_closes_at(p_platform text, p_last_in timestamptz)
returns timestamptz
language sql immutable as $$
  select case
    when p_platform in ('facebook', 'instagram') then p_last_in + interval '24 hours'
    when p_platform = 'tiktok_business' then p_last_in + interval '48 hours'
  end;
$$;

-- The filters above the chat list. Runs as the person asking, so the read
-- rules of conversations and cards apply.
--   waiting:   wrote in the last 7 days without an answer. Chats we can still
--              answer first, then who has waited longest
--   follow_up: has a follow-up time, earliest first
--   mine:      assigned to me
create or replace function public.inbox_conversations(
  p_workspace uuid, p_view text default 'all', p_stage text default null, p_channel uuid default null)
returns setof public.conversations
language sql stable security invoker set search_path = public as $$
  select c.*
    from public.conversations c
    left join public.customer_cards k
      on k.channel_id = c.channel_id and k.customer_key = c.customer_key
   where c.workspace_id = p_workspace
     and (select public.crm_allowed(p_workspace))
     and (p_channel is null or c.channel_id = p_channel)
     and (p_stage is null or coalesce(k.stage, 'new') = p_stage)
     and case p_view
           when 'waiting' then c.waiting_since is not null and c.last_in_at > now() - interval '7 days'
           when 'follow_up' then k.follow_up_at is not null
           when 'mine' then k.assigned_to = auth.uid()
           else true
         end
   order by
     case when p_view = 'waiting'
          then coalesce(public.reply_closes_at(c.platform, c.last_in_at) < now(), false) end,
     case when p_view = 'waiting' then c.waiting_since when p_view = 'follow_up' then k.follow_up_at end,
     c.last_message_at desc nulls last
   limit 100;
$$;

-- The numbers on the filters: people waiting we can still answer, and
-- follow-ups that are due.
create or replace function public.inbox_counts(p_workspace uuid)
returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'waiting', (
      select count(*) from public.conversations c
       where c.workspace_id = p_workspace and c.waiting_since is not null
         and (select public.crm_allowed(p_workspace))
         and c.last_in_at > now() - interval '7 days'
         and coalesce(public.reply_closes_at(c.platform, c.last_in_at) > now(), true)),
    'follow_up', (
      select count(*) from public.customer_cards k
       where k.workspace_id = p_workspace and k.follow_up_at <= now()));
$$;

-- Channels whose cards the caller may use, and who a chat can be given to.
-- Empty without Ultimate, which is how the web knows to show no cards.
create or replace function public.inbox_team(p_workspace uuid)
returns table (channel_id uuid, user_id uuid, name text, avatar_url text, role text, is_me boolean)
language sql stable security definer set search_path = public as $$
  select c.id, m.user_id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(coalesce(p.email, m.email, ''), '@', 1)),
         p.avatar_url,
         m.role::text,
         m.user_id = auth.uid()
    from public.connected_channels c
    join public.workspace_members m on m.workspace_id = c.workspace_id and m.status = 'active'
    left join public.profiles p on p.id = m.user_id
   where c.workspace_id = p_workspace
     and m.user_id is not null
     and (select public.crm_allowed(p_workspace))
     and public.can_use_channel(c.id)
     and public.member_can_use_channel(m.user_id, c.id);
$$;

-- ---------------------------------------------------------------- clean-up

-- A chat whose person becomes known later keeps its card.
create or replace function public.conversations_move_card()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.customer_cards k
     set customer_key = new.customer_key
   where k.channel_id = new.channel_id and k.customer_key = old.customer_key
     and not exists (select 1 from public.conversations c
                      where c.channel_id = old.channel_id and c.customer_key = old.customer_key)
     and not exists (select 1 from public.customer_cards x
                      where x.channel_id = new.channel_id and x.customer_key = new.customer_key);
  return null;
end $$;
drop trigger if exists conversations_move_card on public.conversations;
create trigger conversations_move_card
  after update on public.conversations
  for each row when (old.participant_external_id is distinct from new.participant_external_id)
  execute function public.conversations_move_card();

-- When a person's last chat goes, the card and its notes go with it.
create or replace function public.conversations_drop_card()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.customer_cards k
   using (select distinct channel_id, customer_key from gone) g
   where k.channel_id = g.channel_id and k.customer_key = g.customer_key
     and not exists (select 1 from public.conversations c
                      where c.channel_id = g.channel_id and c.customer_key = g.customer_key);
  return null;
end $$;
drop trigger if exists conversations_drop_card on public.conversations;
create trigger conversations_drop_card
  after delete on public.conversations
  referencing old table as gone
  for each statement execute function public.conversations_drop_card();

-- Someone leaves: their follow-ups go to the owner, the rest is unassigned.
create or replace function public.workspace_members_release_cards()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.customer_cards k
     set assigned_to = case when k.follow_up_at is not null then w.owner_id end
    from public.workspaces w
   where w.id = old.workspace_id and k.workspace_id = old.workspace_id
     and k.assigned_to = old.user_id and w.owner_id is distinct from old.user_id;
  return null;
end $$;
drop trigger if exists workspace_members_release_cards on public.workspace_members;
create trigger workspace_members_release_cards
  after update of status on public.workspace_members
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function public.workspace_members_release_cards();
drop trigger if exists workspace_members_release_cards_del on public.workspace_members;
create trigger workspace_members_release_cards_del
  after delete on public.workspace_members
  for each row execute function public.workspace_members_release_cards();

-- ------------------------------------------------------------------ access

revoke all on function
  public.crm_allowed(uuid),
  public.member_can_use_channel(uuid, uuid), public.can_use_channel(uuid),
  public.refresh_conversation_reply_state(uuid[]), public.messages_reply_state(),
  public.customer_card_for(uuid), public.save_customer_card(uuid, jsonb),
  public.add_customer_note(uuid, text), public.delete_customer_note(uuid),
  public.mark_no_reply_needed(uuid), public.reply_closes_at(text, timestamptz),
  public.inbox_conversations(uuid, text, text, uuid), public.inbox_counts(uuid),
  public.inbox_team(uuid), public.conversations_move_card(),
  public.conversations_drop_card(), public.workspace_members_release_cards()
  from public, anon, authenticated;
grant execute on function
  public.crm_allowed(uuid),
  public.can_use_channel(uuid), public.save_customer_card(uuid, jsonb),
  public.add_customer_note(uuid, text), public.delete_customer_note(uuid),
  public.mark_no_reply_needed(uuid), public.reply_closes_at(text, timestamptz),
  public.inbox_conversations(uuid, text, text, uuid), public.inbox_counts(uuid),
  public.inbox_team(uuid)
  to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.customer_cards; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.customer_notes; exception when duplicate_object then null; end;
  end if;
end $$;

notify pgrst, 'reload schema';
