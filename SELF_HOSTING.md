# Self-hosting Sosial

Run your own Sosial: schedule and publish posts, answer comments and DMs, see your stats, use AI with your own key, all on your own server and domain. Every feature is unlocked with no billing by default; you can add your own Stripe account to sell plans.

## How it fits together

```
 Browser ──HTTPS──> your proxy ──> web (Next.js, selfhost/docker-compose.yml)
    │                                 │
    └──HTTPS──> Supabase <────────────┤
                (database, auth,      │
                 storage, edge        worker (publishes posts, syncs
                 functions)           comments, DMs and stats, sends replies)
                                      │
                                      renderer (draws Studio designs to PNG)
```

You run three containers, **web**, **worker** and **renderer**. Supabase runs next to them, and you pick how:

| | Option A: Supabase Cloud | Option B: self-hosted Supabase |
|---|---|---|
| What it is | A free project on supabase.com | Supabase's official Docker stack on your server |
| Effort | Lowest. Nothing extra to run | More: about 10 extra containers, backups are yours |
| Your data | Hosted by Supabase | Entirely on your machine |
| Server size | 4 GB RAM (building the web app runs out of memory at 2 GB) | 4 GB RAM or more |

Both work the same way with Sosial. You can start on Cloud and move later.

Around Supabase, each outside service is your choice, and most are optional:

| Job | Options |
|---|---|
| Media storage (needed for uploads) | Supabase Storage itself, or any S3-compatible service: Cloudflare R2, AWS S3, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces |
| Sign-in emails and team invites | Supabase Auth with any SMTP provider |
| "Reconnect your account" alert emails | Resend or any SMTP provider |
| AI | Each workspace's own OpenAI, Anthropic, Gemini or OpenRouter key, or an OpenAI-compatible server (Ollama, LM Studio, vLLM) |
| Bot check on sign-up | Cloudflare Turnstile, hCaptcha, or off |
| Stock photos | Pexels, Unsplash, or neither |
| Billing | None (everything unlocked), or your own Stripe account |

## What you need

- A Linux server (x86_64 or arm64) with Docker and Docker Compose. Build the images there: building on Windows or macOS gives the web image the wrong `sharp` binary.
- A domain for Sosial (for example `social.example.com`), and for Option B a second one for Supabase (for example `db.example.com`).
- Node.js 18 or newer on the machine that runs `setup.sh` (it uses the Supabase CLI through `npx`).
- `psql`, or Docker (setup falls back to a `postgres` container).

## 1. Get the code and the config

```bash
git clone <this repository> sosial && cd sosial/selfhost
cp .env.example .env
```

Open `selfhost/.env`. Only section 1 is required to start. Every platform is optional: fill in the ones you want to post to (step 5).

Also in section 1, optionally: `SUPPORT_EMAIL`, `PRIVACY_URL` and `TERMS_URL`. They are shown to your users (the Report link on profile links, the data deletion page, and the agreement box at sign-up). Left empty, those links are hidden.

## 2a. Option A: Supabase Cloud

1. Create a project at [supabase.com](https://supabase.com) (the free plan works).
2. In `.env` set:
   - `SUPABASE_MODE=cloud`
   - `SUPABASE_URL`: Project Settings > API > Project URL
   - `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`: Project Settings > API
   - `SUPABASE_DB_URL`: Project Settings > Database > Connection string > URI. The Session pooler string works from any server; the direct one needs IPv6.
   - `SUPABASE_PROJECT_REF`: the part before `.supabase.co`
3. Log the Supabase CLI in once, so setup can deploy the edge functions: `npx supabase login`.

## 2b. Option B: self-hosted Supabase

1. Install Supabase's Docker stack by following [their guide](https://supabase.com/docs/guides/self-hosting/docker): clone `github.com/supabase/supabase`, copy the `docker` folder somewhere like `/opt/supabase/docker`, generate your own keys and passwords in its `.env` (never keep the example ones), then `docker compose up -d`.
2. Put HTTPS in front of its API gateway (port 8000) on your Supabase domain, for example `db.example.com`. Keep ports 8000, 5432 and 6543 bound to `127.0.0.1`: Docker's published ports skip most firewalls.
3. In `.env` set:
   - `SUPABASE_MODE=self`
   - `SUPABASE_URL=https://db.example.com`
   - `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`: `ANON_KEY` and `SERVICE_ROLE_KEY` from the Supabase `docker/.env`
   - `SUPABASE_DB_URL=postgresql://postgres:<POSTGRES_PASSWORD>@localhost:5432/postgres`
   - `SUPABASE_DOCKER_DIR=/opt/supabase/docker`
4. Run `setup.sh` (next step) on this same server. It copies Sosial's edge functions into `volumes/functions`, adds a `docker-compose.override.yml` that gives them their settings, and restarts the functions service.

Optional: if web and worker run on the same server as Supabase, you can point the worker straight at the gateway instead of going out through your proxy. Join the Supabase network in a `selfhost/docker-compose.override.yml` and set `SUPABASE_INTERNAL_URL` to the gateway's service name and port (for example `http://kong:8000`; check the service name in Supabase's compose file).

## 3. Run setup

```bash
cd selfhost
./setup.sh
```

It is safe to run again, and you should after every update. It:

1. generates the internal secrets (`CRON_TOKEN`, `INBOX_COPILOT_TOKEN`, `LINK_STATS_SALT`, `SOSIAL_RENDER_KEY`) into `.env`;
2. applies the database migrations (`supabase/migrations`: the whole schema, the reference data and the scheduled jobs);
3. sets the billing mode (every workspace gets every feature unless `SOSIAL_SELF_HOSTED=0`) and points the scheduled jobs at your edge functions;
4. writes `selfhost/functions.env` and installs the edge functions (Cloud: `supabase secrets set` and `functions deploy`; self-hosted: copied into the Docker stack);
5. self-hosted Supabase only: when `S3_ENDPOINT` is empty, points media storage at Supabase Storage (next section), and when no email is set, copies Supabase's `SMTP_*` settings for the alert emails.

### Media storage

Images and videos go straight from the browser to an S3-compatible store on short-lived signed links; the web server never handles the bytes. Set the `S3_*` values in section 6 of `.env`, then run `./setup.sh` and `docker compose up -d --build`. The store must be reachable from browsers over HTTPS.

- **Supabase Storage (self-hosted Supabase).** Nothing to do: setup fills in `S3_ENDPOINT=https://db.example.com/storage/v1/s3` and the keys from Supabase's `docker/.env` (`REGION`, `S3_PROTOCOL_ACCESS_KEY_ID`, `S3_PROTOCOL_ACCESS_KEY_SECRET`). Replace those two keys with your own random values before you start (the example ones are public). Supabase limits each file to 50 MB by default; for longer videos raise `FILE_SIZE_LIMIT` on its `storage` service (for example `10737418240` for 10 GB) and run `docker compose up -d storage`.
- **Supabase Storage (Cloud).** Storage > S3 Configuration: turn on the S3 connection and create an access key. Set `S3_ENDPOINT=https://<project-ref>.supabase.co/storage/v1/s3`, `S3_REGION` to the region shown there, and the key pair. The free plan allows files up to 50 MB; paid plans can raise the limit in Storage settings.
- **Cloudflare R2.** Create a bucket and an API token with read and write on it. `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `S3_REGION=auto`.
- **AWS S3.** `S3_ENDPOINT=https://s3.<region>.amazonaws.com`, `S3_REGION=<region>`, keys of an IAM user limited to the bucket.
- **MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces, Garage.** Their S3 endpoint and region, and an access key for the bucket.

`S3_BUCKET` defaults to `sosial-media`; the database creates that bucket in Supabase Storage, elsewhere create it yourself. Keep the bucket private. For services other than Supabase, add a CORS rule to the bucket that allows `PUT`, `GET` and `HEAD` from your `SITE_URL` with any header; exposing the `ETag` header is optional.

Then do the two one-time steps it prints at the end:

- **Auth URLs.** Site URL `https://social.example.com`, redirect URLs `https://social.example.com/**`. Cloud: Authentication > URL Configuration. Self-hosted: `SITE_URL` and `ADDITIONAL_REDIRECT_URLS` in Supabase's `docker/.env`, then `docker compose up -d auth`.
- **Email.** Sign-in, confirmation and team invite emails come from Supabase Auth. Set up SMTP there with any provider (Cloud: Authentication > Emails > SMTP; self-hosted: the `SMTP_*` values in `docker/.env`). The built-in Cloud mailer only sends a few emails an hour. See "Emails" below for the Sosial-styled templates.

## 4. Start Sosial

```bash
docker compose up -d --build
docker compose logs -f web worker
```

The web app listens on `127.0.0.1:3000`. Put HTTPS in front of it. With [Caddy](https://caddyserver.com) that is the whole config:

```
social.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Open your domain, create an account, and you are in. Invite your team from Settings > Team.

### Admin

The admin pages (`/admin`: reports, announcements, popups, template moderation) are for accounts listed in `public.app_admins`. Make yourself an admin once, after signing up, in the Supabase SQL editor or with `psql "$SUPABASE_DB_URL"`:

```sql
insert into public.app_admins (user_id)
select id from auth.users where email = 'you@example.com';
```

### Sign-up checks (optional)

The database has a sign-up guard, `public.hook_before_user_created`: it refuses throwaway email domains and Gmail dot/plus aliases of an existing account, limits sign-ups from one uncommon domain to 5 an hour, and pauses email sign-up during a flood (Google sign-in stays open). Refusals are logged in `public.signup_rejections`. If the check itself fails, the sign-up goes through. It is off until you point Supabase Auth at it:

- Cloud: Authentication > Hooks > Before User Created, type Postgres, function `public.hook_before_user_created`.
- Self-hosted: on the `auth` service set `GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED: "true"` and `GOTRUE_HOOK_BEFORE_USER_CREATED_URI: "pg-functions://postgres/public/hook_before_user_created"`, then `docker compose up -d auth`.

The blocked domains are in `public.signup_blocked_domains`; add or remove rows to change the list.

**Bot check.** Sign-up and Google sign-in can ask for a [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/) or [hCaptcha](https://www.hcaptcha.com) check. Set `CAPTCHA_PROVIDER` (`turnstile` or `hcaptcha`), `CAPTCHA_SITE_KEY` and `CAPTCHA_SECRET_KEY` in `.env`, then `docker compose up -d --build web`. With either key empty there is no check.

## 5. Connect social platforms

Each network needs a developer app of your own, with these values in `selfhost/.env`. Register this callback URL in every app:

```
https://social.example.com/auth.html
```

| Network | Where | `.env` values |
|---|---|---|
| Facebook Pages, Instagram (via Facebook) | developers.facebook.com | `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` |
| WhatsApp Business (chats, templates, campaigns; optional) | developers.facebook.com | `WHATSAPP_CONFIG_ID` and the Meta values above, see "WhatsApp" below |
| Instagram (Instagram Login) | developers.facebook.com | `IG_APP_ID`, `IG_APP_SECRET` |
| Threads | developers.facebook.com | `THREADS_APP_ID`, `THREADS_APP_SECRET` |
| TikTok | developers.tiktok.com | `TT_CLIENT_KEY`, `TT_CLIENT_SECRET` (photo posts also need `TT_PHOTO_HOST`) |
| TikTok Business (comments, DMs, analytics) | business-api.tiktok.com | `TT_BUSINESS_CLIENT_ID`, `TT_BUSINESS_CLIENT_SECRET` (redirect URL: `https://<your domain>/api/oauth/tiktok-business/`) |
| TikTok Shop (product links, clicks and sales; optional) | partner.tiktokshop.com | `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`, and `TIKTOK_SHOP_SERVICE_ID` to connect a seller's shop (redirect URL: `https://<your domain>/api/oauth/tiktok-shop/callback`) |
| YouTube, Google Business Profile | console.cloud.google.com | `YT_CLIENT_ID`, `YT_CLIENT_SECRET` |
| LinkedIn | linkedin.com/developers | `LI_CLIENT_ID`, `LI_CLIENT_SECRET` |
| Pinterest | developers.pinterest.com | `PIN_CLIENT_ID`, `PIN_CLIENT_SECRET` |
| X | developer.x.com | `X_CLIENT_ID` (and `X_CLIENT_SECRET` if your app is a confidential client) |

Bluesky, Mastodon, Telegram, Discord, WordPress, Ghost, Dev.to, Hashnode and VK connect with a token or app password inside Sosial and need nothing here.

### X

With `X_CLIENT_ID` set, Sosial posts to X and reads the numbers on your own posts. The **X inbox** is on by default (`X_INBOX=1`): replies and mentions arrive in Community > Comments, X DMs in Community > Messages, and you, the inbox copilot, auto-reply rules and MCP agents can answer them.

- X bills your developer account for every post and DM its API returns, so a busy account costs more. To keep X to publishing and analytics only, set `X_INBOX=0`.
- DMs need an X API plan that includes messaging. Without it X answers DM reads with 403, Sosial pauses that channel's DM reads and comments keep working.
- After changing `X_INBOX`, run `./setup.sh` (it updates the database setting) and `docker compose up -d --build` (the web app reads it at build time). Reconnect each X channel once after turning it on, so X grants the `dm.read` and `dm.write` scopes.

### LinkedIn

Your LinkedIn app needs the **Community Management API** product. Sosial asks for `r_basicprofile`, `w_member_social`, `r_organization_social`, `w_organization_social`, `r_organization_social_feed`, `w_organization_social_feed` and `rw_organization_admin`. The two `_feed` permissions read and answer comments on Company Page posts.

### YouTube

Google gives each project a daily allowance (10,000 units by default), shared by every channel on your server. Sosial's background reads stop at 70% of it, so connecting and posting keep working. If Google raises yours, set `YT_DAILY_QUOTA`.

### WhatsApp

WhatsApp Business chats, auto replies, templates and campaigns live in the **CRM** menu. They are hidden until you set them up:

1. Add the WhatsApp product to your Meta app and ask Meta for the `whatsapp_business_management` and `whatsapp_business_messaging` permissions.
2. Create a Facebook Login for Business configuration for WhatsApp Embedded Signup, and put its id in `WHATSAPP_CONFIG_ID`. Add your domain to the app's allowed domains.
3. Set the WhatsApp webhook to `https://<your Supabase URL>/functions/v1/whatsapp-webhook` with your `META_WEBHOOK_VERIFY_TOKEN` (or a separate `WHATSAPP_VERIFY_TOKEN`). Subscribe to `messages`, `account_update`, `user_preferences`, `message_template_status_update`, `message_template_quality_update`, `template_category_update`, `smb_message_echoes`, `smb_app_state_sync` and `history`.
4. While Meta reviews your app, put your own email in `WHATSAPP_TESTERS`. To open it to every workspace, set `WHATSAPP_OPEN=1`.
5. Run `./setup.sh` and `docker compose up -d --build`.

Meta bills each business for its own WhatsApp messages. If WhatsApp is in a separate Meta app, also set `WHATSAPP_APP_ID` and `WHATSAPP_APP_SECRET`.

### WooCommerce

CRM > Apps connects a WooCommerce shop: orders become customers and leads. There is nothing to set, but the shop must be able to reach your `SITE_URL` over HTTPS.

For Meta's comment and DM webhooks, set the callback to `https://<your Supabase URL>/functions/v1/meta-webhook` with the same `META_WEBHOOK_VERIFY_TOKEN`. Meta also asks for:

- Deauthorize callback: `https://<your Supabase URL>/functions/v1/meta-deauthorize`
- Data deletion request URL: `https://<your Supabase URL>/functions/v1/meta-data-deletion` (people are then sent to `https://social.example.com/delete-data`)
- Privacy policy URL: your own (`PRIVACY_URL`)

After changing platform values, run `./setup.sh` again (it updates the edge functions) and `docker compose up -d` (it updates the worker).

Most networks review apps before they can post for accounts other than yours. Until then, add your own accounts as testers in each developer app.

## 6. AI

In Settings > Team > **Your AI key**, an owner or admin pastes a key for OpenAI, Anthropic, Gemini or OpenRouter. The key is stored encrypted in Supabase Vault and only used by your server. Captions, the content bank, Studio and the inbox copilot (AI replies to comments and DMs) all use it.

- `AI_ALLOW_CUSTOM_BASE_URL=1` also allows OpenAI-compatible servers such as Ollama, LM Studio or vLLM. Only turn it on if you trust everyone who can edit workspace settings: your server will call whatever URL they enter.
- `OPENAI_API_KEY` is an optional fallback for workspaces without their own key.

## Emails

**Sign-in emails** (confirm, magic link, password reset, invite, email change) are sent by Supabase Auth. `supabase/email-templates` has Sosial-styled versions that link to your own Site URL:

- Cloud: Authentication > Emails > Templates, paste each `.html` file into the matching template. Subjects are in `subjects.env`.
- Self-hosted: serve the folder over HTTP (any static server works) and set `GOTRUE_MAILER_TEMPLATES_CONFIRMATION`, `..._RECOVERY`, `..._MAGIC_LINK`, `..._INVITE` and `..._EMAIL_CHANGE` on the auth service to their URLs.

To change the wording, edit `supabase/email-templates/build.mjs` and run `node supabase/email-templates/build.mjs`.

**Team invites** are Supabase Auth emails too, so they use the same SMTP. If an invite email can't be sent, the inviter gets the link to share instead.

**Channel alerts** ("reconnect your account") are Sosial's own emails. Set `EMAIL_FROM` and either `RESEND_API_KEY` ([Resend](https://resend.com)) or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` (any SMTP provider), then run `./setup.sh`. On self-hosted Supabase, setup copies its SMTP settings when you leave these empty. Supabase Cloud blocks ports 25 and 587 from edge functions, so use port 465 there. Without email, the alerts still appear in the app.

## Billing (optional)

By default there is no billing: every workspace gets every feature and no limits. To sell plans with your own Stripe account:

1. In Stripe, create a product per plan with a monthly and a yearly price (Solo, Team, Business), plus an optional one-time price for the lifetime plan.
2. In `selfhost/.env` set `SOSIAL_SELF_HOSTED=0`, `STRIPE_SECRET_KEY` and every `STRIPE_PRICE_*` Price ID.
3. Add a webhook endpoint `https://social.example.com/api/billing/webhook` for `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
4. Run `./setup.sh` (it switches the database to billing mode) and `docker compose up -d --build web`.

Plan limits live in `apps/web/src/lib/billing/plans.ts` and the `public.plan_limits` table.

**Selling on profile links** uses Stripe Connect: each seller connects their own Stripe account and gets paid directly, and your platform account receives an application fee per sale (set per plan in `apps/web/src/lib/linkSelling.ts`). Turn on Connect in your Stripe dashboard, then add a second webhook endpoint `https://social.example.com/api/sell/webhook` that listens to events on connected accounts (`account.updated`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`) and put its secret in `STRIPE_CONNECT_WEBHOOK_SECRET`. This works in both billing modes.

## Updating

```bash
git pull
cd selfhost
./setup.sh                    # new migrations and edge functions
docker compose up -d --build  # new web and worker
```

## Backups

- **Cloud:** daily backups are included on paid Supabase plans. On the free plan, schedule your own `pg_dump "$SUPABASE_DB_URL"`.
- **Self-hosted:** back up Postgres (`pg_dump`) and the storage volume (`docker/volumes/storage`), and keep copies off the server. Test a restore now and then.
- **Media in another store** (R2, S3, MinIO ...): use that service's own versioning or replication.

## What is not included

- Mobile apps: use the web app on desktop and phone.
- The hosted service's marketing site, blog, docs and content bots.
- Idle accounts are never deleted automatically.

## Troubleshooting

| Problem | Fix |
|---|---|
| The web image crashes on image uploads | It was built on Windows or macOS. Build it on the Linux server. |
| Changed `SUPABASE_URL`, `SITE_URL`, `SUPPORT_EMAIL`, `PRIVACY_URL` or `TERMS_URL` but nothing changed | Those are baked into the web build: `docker compose up -d --build web`. |
| Studio downloads or AI designs time out | Check `docker compose logs renderer`. It needs `SOSIAL_RENDER_KEY` (setup generates it) and must reach the web container. |
| "Redirect URI mismatch" when connecting a channel | The platform app must list exactly `https://<SITE_URL>/auth.html`. |
| Sign-in link opens the wrong site | Fix the Supabase Auth Site URL and redirect URLs (step 3). |
| Posts stay "scheduled" | Check `docker compose logs worker`. It needs `SUPABASE_SERVICE_ROLE_KEY` and a reachable `SUPABASE_URL`. |
| Edge functions return 401 on self-hosted Supabase | The override from setup must set `VERIFY_JWT: "false"` on the functions service; rerun `./setup.sh`. |
| `db push` fails to connect on Cloud | Use the Session pooler connection string; the direct one needs IPv6. |
| "Media storage is not set up" on upload | Set the `S3_*` values (see "Media storage") and rerun `./setup.sh`. |
| Uploads fail with a CORS or network error | Add the bucket CORS rule from "Media storage", and check that `S3_ENDPOINT` opens over HTTPS from a browser. |
| `SignatureDoesNotMatch` from storage | `S3_REGION` must match the service (Supabase: the `REGION` in its `.env`, or the region its dashboard shows). |
| Large videos fail on Supabase Storage | Raise its file size limit (see "Media storage"). |

## License

Sosial is licensed under the [GNU AGPL v3](LICENSE). If you run a modified version for other people, share your changes with them under the same license.
