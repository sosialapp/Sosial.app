# Changelog

Sosial is developed in the open alongside the hosted Sosial service.
New features land here in regular releases. Versions are dated
(`vYYYY.MM.DD`). After updating, run `selfhost/setup.sh` again: it applies new
database migrations and installs new edge functions.

## Unreleased

### Improved

- **New accounts get their profile photo right after connecting.** Before,
  a missing photo was only fetched when someone opened the Channels page. Run
  `selfhost/setup.sh`, then `docker compose up -d --build` to update the worker.

## v2026.12.21.1

### Security

- **Telegram channel photos no longer expose the bot token.** Telegram's photo
  links contain the token, and they were saved where everyone in the workspace
  could read them. Sosial now keeps its own copy of the photo. **Please
  update:** run `selfhost/setup.sh` to apply the new migration (p315), which
  also removes the links already saved. If someone in a workspace should not
  have had the token, get a new one from @BotFather and reconnect the channel.

### Fixed

- **Connecting channels works with paid plans on.** With
  `SOSIAL_SELF_HOSTED=0`, free workspaces could not connect any channel, and
  paid ones with a channel limit could not either, because two database
  functions were missing. In every setup, the Channels page now shows how many
  channels are in use again. Run `selfhost/setup.sh` to apply the new
  migration (p316).

## v2026.12.21

### Security

- **Team functions now refuse people who are not on the team.** Any signed-in
  user who knew the ids could cancel invites, remove members, or change roles,
  channel access and billing access in someone else's team, and could create
  invites for it. **Please update:** run `selfhost/setup.sh` to apply the new
  migrations (p311 and p312).

### Fixed

- **Accepting a team invite works again.** Every accept failed and undid the
  join. New teammates now join straight from the email and then pick a
  password, and an invite survives signing up, signing in or resetting a
  password on the way. If you pasted `supabase/email-templates/invite.html`
  into Supabase Auth, paste the new version: its link changed.

- **TikTok Business photo posts.** TikTok's Business API refuses photo
  posts, so a TikTok Business account now also keeps the same account's
  regular TikTok login, used only for photos. When TikTok (`TT_CLIENT_KEY`)
  is set up too, connecting TikTok Business goes straight on to that second
  approval; existing accounts get an "Approve now" link on Channels. Sosial
  checks both logins are the same account. Run `selfhost/setup.sh` to apply
  the new migration and install the `tiktok-photo-login` function.

## v2026.12.19

### New

- **Zap, your agentic social media manager.** Zap reads your comments, DMs and
  stats, then suggests replies, posts and fixes. You approve each one, or turn
  on autopilot for the kinds you trust. Every action can be undone, and Zap
  learns your voice, your rules and your shop's facts. A weekly report shows
  what it did and what worked, also by email (set `SITE_URL` and an email
  sender). On a self-hosted install every workspace gets Zap.
- **TikTok Business channel.** Connect a TikTok Business account for comments,
  DMs, posts and analytics in the inbox. Set `TT_BUSINESS_CLIENT_ID` and
  `TT_BUSINESS_CLIENT_SECRET` (see SELF_HOSTING.md).
- **More inbox channels.** Comments and messages from Telegram, VK, WordPress,
  Hashnode, DEV and Google reviews.
- **DM a commenter, start a new DM, mentions inbox.** Reply privately to a
  comment, message someone by handle, and see every mention in one place.
- **Tag people** in posts and photos.
- **Posts view.** The latest 50 posts of every channel, made in Sosial or
  directly on the network, with likes, comments, shares and views. Delete a
  post on the network, or only in Sosial.
- **Auto-reply variants.** Up to 5 responses per rule, rotated, with their own
  DM text and timing.
- **Short-link click sources.** See where clicks on your short links came from.

### REST API and MCP

- DM tools: list conversations, read and reply, DM a commenter, start a DM.
- Channel posts: list the latest posts and delete them on the network.
- Publish now, and a posting mode per key or AI connection: Auto, Approve
  first or Drafts only.
- Every MCP tool is also a REST call (`/api/v1/tools`).
- Media from a URL up to each network's own limit, and temporary uploads.
- One shared request budget per workspace across API keys and MCP.
- The Studio design tools are no longer offered over MCP.

### Database

- Migrations p246 to p306. `setup.sh` applies them.

## v2026.12.13

- Link page forms with codes, maps and countdowns.
- Short links.
- Content bank auto-learn.
- MCP approvals: approve an AI connection once, when it connects.
- LinkedIn comments, link share previews, meta token health checks.

## v2026.12.07

- X inbox: DMs, replies and mentions on X (`X_INBOX`, on by default).
- REST API: read, edit, schedule, unschedule and delete a post.
- New Dock grid menu; the Post page is only for posting.

## v2026.12.06

- First open-source release: scheduling and publishing to 18 networks, unified
  inbox, link-in-bio page and shop, content bank, MCP server and REST API.
- Self-hosting with Docker: any S3 store, SMTP alerts, hCaptcha.
