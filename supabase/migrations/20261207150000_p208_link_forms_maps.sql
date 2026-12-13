-- P208 · Link pages: form blocks and map blocks.
--
--   link_blocks.kind = 'form'   questions visitors answer right on the page
--     title / subtitle    the form's heading and intro (optional)
--     media_id            a cover picture (optional)
--     data.fields         the questions: [{id, type, label, required?, options?, placeholder?}]
--     data.submit         the button's words; data.thanks the thank-you message
--
--   link_blocks.kind = 'map'    a Google Map of a place
--     data.place / zoom / sat / shape / directions
--
-- The app validates block data (lib/linkBlocks.ts, lib/linkForms.ts) and
-- the existing link_block_check trigger still proves media_id belongs to
-- the workspace. No new document version: both are blocks like any other.
--
--   link_form_responses   one row per form sent from a live page. Written
--                         only by the server (service role) after checking
--                         the answers against the live release; members
--                         read and delete their workspace's rows.
--
-- Files visitors attach go to the S3-compatible store under link-form-files/
-- (private); answers hold the object key, and members get short download
-- links from /api/link/form/responses.
--
-- Apply before deploying the web app that can create form and map blocks.

alter table public.link_blocks drop constraint if exists link_blocks_kind_check;
alter table public.link_blocks add constraint link_blocks_kind_check
  check (kind in ('link', 'product', 'embed', 'header', 'social', 'faq', 'dropdown', 'flip', 'banner', 'video', 'collection', 'image', 'form', 'map'));

create table if not exists public.link_form_responses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  page_id uuid references public.link_pages (id) on delete set null,
  -- The form block (no foreign key: a form can be deleted and its answers kept).
  block_id uuid not null,
  -- [{id, label, type, value}]: each question as it read when it was answered.
  answers jsonb not null check (jsonb_typeof(answers) = 'array' and pg_column_size(answers) <= 65536),
  -- The day's hashed visitor (lib/linkPageServer visitorId), for spam limits; never the IP.
  visitor text check (visitor is null or visitor ~ '^[0-9a-f]{16}$'),
  country text check (country is null or country ~ '^[A-Z]{2}$'),
  created_at timestamptz not null default now()
);
create index if not exists link_form_responses_block_idx on public.link_form_responses (workspace_id, block_id, created_at desc);
create index if not exists link_form_responses_visitor_idx on public.link_form_responses (block_id, visitor, created_at desc);

alter table public.link_form_responses enable row level security;
drop policy if exists link_form_responses_member_read on public.link_form_responses;
create policy link_form_responses_member_read on public.link_form_responses
  for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists link_form_responses_member_delete on public.link_form_responses;
create policy link_form_responses_member_delete on public.link_form_responses
  for delete to authenticated using (public.is_workspace_member(workspace_id));
revoke all on public.link_form_responses from anon, authenticated;
grant select, delete on public.link_form_responses to authenticated;
grant select, insert, update, delete on public.link_form_responses to service_role;

notify pgrst, 'reload schema';
