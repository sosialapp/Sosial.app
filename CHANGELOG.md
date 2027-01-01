# Changelog

Sosial is developed in the open alongside the hosted Sosial service.
New features land here in regular releases. Versions are dated
(`vYYYY.MM.DD`). After updating, run `selfhost/setup.sh` again: it applies new
database migrations and installs new edge functions.

## v2027.01.01

After updating, run `selfhost/setup.sh`, then `docker compose up -d --build`.
There are 25 new database migrations and three new edge functions
(`whatsapp-connect`, `whatsapp-templates` and `whatsapp-webhook`).

### Please read first

- **Removed teammates lose access at once.** Removing someone now revokes the
  API keys and connected AI apps they made in that team. Posts they had queued
  are not published. The update also revokes keys of people removed earlier.
- **LinkedIn asks for two more permissions**, `r_organization_social_feed` and
  `w_organization_social_feed`. Your LinkedIn app needs the Community
  Management API product. Reconnect LinkedIn to get comments on Page posts.
- **YouTube data is kept for 30 days at most** unless it is read again, as
  Google's rules ask. YouTube numbers are now shown on their own and are no
  longer added to other networks' totals.
- **Deleting really deletes the files.** When an account, workspace or channel
  is deleted, its uploaded media and profile pictures go too.
- **Building needs 4 GB RAM.** The web app runs out of memory at 2 GB.

### New

- **CRM.** A new menu with Home, Leads and Customers, sales on the person's
  card, and a board you can drag. Form answers on link pages become leads, and
  sales become customers.
- **WooCommerce.** Connect a shop under CRM > Apps. Orders become customers and
  leads.
- **WhatsApp Business.** Chats with quotes, reactions and files, auto replies,
  message templates, and campaigns with results and follow-ups. It is hidden
  until you set up your own Meta app, see "WhatsApp" in SELF_HOSTING.md. This
  part is new, so try it with one number first.
- **A text for each network.** One post can say something different on each
  channel.
- **Cancel a scheduled post** with one button.
- **TikTok covers.** Pick a moment of the video, or your own picture on a TikTok
  Business account.
- **YouTube title and visibility.** Public, unlisted or private.
- **Zap in the chat.** Zap draws the flow while you talk, shows each step, keeps
  past chats, and writes the way you write (needs an AI key).
- **Page tours.** A short walkthrough on every main page, in all app languages.

### Improved

- **Lost logins are noticed sooner.** LinkedIn, Pinterest and Threads logins
  that end early are found within about 6 hours, or at the first refused post.
- **TikTok videos that are too small or too large** are resized before posting.
- **Comments on LinkedIn Page posts** come in, can be answered, and are counted.
- **YouTube's daily allowance lasts.** Background reads stop at 70% of it, so
  connecting and posting keep working.
- **Posts and replies go first** when the worker is busy.
- **Connect forms say what went wrong** instead of showing an error code.
- **Links and media on WordPress.com sites** are no longer refused.

### REST API and MCP

- Editing a post's text now changes what every network publishes. Channels with
  their own text keep it and are listed in `kept_own_text`. The text of a thread
  cannot be edited this way.
- `tiktok_cover` on posts sets the cover of TikTok videos and photo posts.
- A post that is going out at that moment can no longer be unscheduled or
  deleted.

### Settings

All optional:

- `WHATSAPP_CONFIG_ID`, `WHATSAPP_OPEN`, `WHATSAPP_TESTERS`,
  `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`
- `YT_DAILY_QUOTA`: your Google project's daily YouTube units (10,000)
- `X_CLIENT_SECRET`: only if your X app is a confidential client

### Database

- p355 to p393. Numbers that are missing belong to the hosted service.

## v2026.12.27

After updating, run `selfhost/setup.sh`, then `docker compose up -d --build`.
There are 6 new database migrations and two new edge functions
(`connect-substack` and `post-ready-email`).

### Please read first

- **The app looks different on computers.** The menu is now on the left. Fold
  it with the button at the bottom to get the small icon bar back.
- **Only if you sell plans (`SOSIAL_SELF_HOSTED=0`):** when an owner has more
  channels than the plan allows for over an hour, the newest ones are paused.
  Nothing is deleted, and the owner can choose which ones stay on. After a
  failed payment the plan stays for 3 days, then the workspace moves to Free
  until the invoice is paid.

### New

- **A new look on computers.** A left menu, calmer pages, round buttons and
  dark mode everywhere. The sign-in page is dark by default, with a switch.
- **Quick find.** Press Ctrl K (Cmd K on a Mac) to jump to a page or open a post.
- **Substack, one tap.** Substack has no posting API. At post time Sosial
  reminds you and opens Substack with your text filled in. You press Post, then
  tap "I posted it". People without the phone app get the reminder by email.
- **Simpler Auto-replies and Zap.** A rule is now a short flow you can read:
  when this happens, do that. Tell Zap what you want and it builds the flow for
  you to check and turn on (needs an AI key).
- **Answer comments on chosen posts only.** Pick up to 50 posts for a rule, or
  leave it on every post.
- **35 ready-made captions** in Templates and next to the composer, in English
  and Malay.
- **Sliding banners** on profile links: several pictures visitors swipe
  through, each with its own words and link.

### Improved

- **Hold to delete.** Big deletes no longer ask you to type a name. Press and
  hold the button instead.
- **Plan cards** are easier to compare (only with paid plans on). Solo now
  connects 10 channels, was 6.

- **Posts on a paused channel** wait up to 6 hours for it to come back, then
  fail where you can see it. Old posts never go out all at once.

### REST API

- Channels list `one_tap: true` for Substack: a person finishes these posts.

### Database

- p346 to p351. No new settings are needed.

## v2026.12.25

After updating, run `selfhost/setup.sh`, then `docker compose up -d --build`.
There are 21 new database migrations and several updated edge functions.

### Please read first

- **Teammates now only see and use the channels they have in Team.** This
  covers chats, comments, mentions, posting and analytics, in the app, the REST
  API and MCP. Owners, admins and teammates with all channels keep everything.
  Check Team > channel access after updating.
- **Posts by teammates always wait for approval.** The rule now lives in the
  database, so it also covers the API and MCP. An owner or admin approves them
  under Approvals. The same goes for API keys made by a teammate.
- **Reconnect Pinterest.** Sosial now asks for `boards:write`, which Pinterest
  needs to create a Pin.

### New

- **TikTok Shop.** Connect a creator's TikTok Shop login, pick a product and
  post a video or photos with the shop link. Connect a seller's shop to see
  clicks and sales per video in Analytics. Optional, and needs your own TikTok
  Shop app (see "New settings").
- **Customer cards in Messages.** Give each person a stage, a follow-up time,
  an owner and notes. Filter chats by who is waiting for a reply, who is due a
  follow-up and which are yours. Every self-hosted workspace gets them; with
  paid plans on, they are part of Ultimate.
- **Chat with Zap.** Ask Zap about your week, or ask for posts, replies and
  rules. It answers with cards you approve. Auto-reply rules can also be drawn
  as a flow.
- **Video editor in Create.** Trim, split and join clips, change the shape and
  put text on the video, all in the browser.
- **More languages.** The app now speaks Indonesian, Thai and Vietnamese, and
  the Spanish translation is complete. The sign-in page has a language menu.
- **Link forms:** a response limit, open and close times, and a send button
  with its own colors and corners.
- **QR code:** a shape with one corner per link.
- **First post step.** After connecting the first channel, new workspaces go
  straight to writing a first post, now also for TikTok and YouTube.

### Improved

- **New accounts get their profile photo right after connecting.** Before, a
  missing photo was only fetched when someone opened the Channels page.
- **Bigger images.** Upload images up to 5 GB. The worker makes a smaller copy
  for each network that needs one. YouTube videos can be up to 10 GB.
- **"Delete from the networks too" really deletes there.** Before, the post
  stayed live. A plain delete now only removes it from Sosial.
- **No scheduled post stays queued forever.** A check every 5 minutes puts a
  late post back in the queue, or marks it failed so you can retry it.
- **Drafts and failed posts no longer use up the scheduled-post limit** (only
  matters with paid plans on).
- **Auto-replies:** the per-person cooldown counts per rule, and Instagram
  comments are checked every 5 minutes when a rule covers the account.
- **Telegram:** GIFs move, and deleting an album removes all of it.
- **LinkedIn** channels that post as a Company Page show the Page's name.
- **Facebook connect** finds Pages that Meta's list leaves out.
- **X and YouTube** logins survive short hiccups on their side.
- Disconnected accounts no longer show an "expired login" warning.
- Facebook and Instagram calls use Graph API v27.0.

### REST API and MCP

- `POST /api/v1/media` with `{"contentType","bytes"}` returns an upload link
  for big files (images up to 50 MB, videos up to 10 GB). Finish with
  `POST /api/v1/media/{id}/complete`.
- New MCP tool `upload_media`: a link, a small file inline, or an upload link.
- Channels list `photos_ready` for TikTok Business accounts: photo posts need
  the account's second TikTok login, videos do not.
- API keys follow the channels and role of the person who made them.

### Security

- Media links given to the API are looked up first, and refused when they
  point at a private or local address.
- Next.js, sharp and other packages updated.

### Fixed

- VK takes text and links only. Posts with photos are refused right away
  instead of failing when they publish.

### Database

- p306, p308, p317 to p319, p321, p324, p325, p327, p330 to p333, p337 to p339
  and p341 to p345. Numbers that are missing belong to the hosted service.
- p324 adds an optional tighter Free plan (a monthly post limit, 7-day
  analytics). It is **off** unless you switch it on; the file says how.
- p338 changes the paid plan limits: auto-replies a day (Solo 1,000, Business
  15,000) and Business workspaces (10). Self-hosted mode stays unlimited.

### New settings

All optional, in `selfhost/.env`:

- `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`: your TikTok Shop app.
- `TIKTOK_SHOP_SERVICE_ID`: only to connect a seller's shop.
- `TIKTOK_SHOP_OPEN` (default 1) and `TIKTOK_SHOP_TESTERS`: set the first to 0
  to show TikTok Shop only to the listed emails.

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
