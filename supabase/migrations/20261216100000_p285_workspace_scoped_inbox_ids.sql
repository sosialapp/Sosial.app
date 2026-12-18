-- P285 - Scope inbox comment and conversation external ids by workspace.
--
-- The same social account can be connected in two workspaces (for example a
-- PAYG developer account and a Sosial live workspace). Platform ids are only
-- unique per connected account/workspace, not globally, so the old global
-- unique (platform, external_id) made one workspace's comment or conversation
-- hide the other workspace's row.
begin;

alter table public.comments
  drop constraint if exists comments_platform_external_id_key;
alter table public.comments
  add constraint comments_workspace_platform_external_key
  unique (workspace_id, platform, external_id);

alter table public.conversations
  drop constraint if exists conversations_platform_external_id_key;
alter table public.conversations
  add constraint conversations_workspace_platform_external_key
  unique (workspace_id, platform, external_id);

commit;
notify pgrst, 'reload schema';
