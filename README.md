# Sosial

Open-source social media manager you run yourself. Plan, write and publish to every network from one calendar, answer comments and DMs from one inbox, and give everyone a link-in-bio page with a shop. Bring your own server, your own domain, your own AI key and, if you want to charge for it, your own Stripe account.

Licensed under the [GNU AGPL v3](LICENSE).

## What it does

- **Composer, calendar and queue.** Write once, tailor per network, schedule or post now. Drag posts around the month, week, day or list view.
- **Publishing to 18 networks.** Instagram, TikTok, YouTube, Facebook, Threads, X, LinkedIn, Pinterest, Bluesky, Mastodon, Telegram, Discord, WordPress, Ghost, Dev.to, Hashnode, VK and Google Business Profile.
- **Inbox.** Comments and DMs from every connected account in one place, with an AI copilot that drafts replies and auto-reply rules for keywords.
- **Profile link.** A link-in-bio page at `your-domain/@name` with themes, blocks, analytics, QR codes and templates people can share.
- **Shop.** Sell digital files and products on a profile link through Stripe Connect.
- **Content bank.** Save ideas, notes, links and media, and turn them into posts later.
- **Studio.** Design screenshot-style post cards and carousels, export them as images or post them directly.
- **AI with your own key.** Captions, ideas, Studio designs and inbox replies, using OpenAI, Anthropic, Gemini, OpenRouter or any OpenAI-compatible server (Ollama, LM Studio, vLLM). Keys stay encrypted in your database.
- **Automation and API.** A REST API with workspace keys, and an MCP server so AI assistants such as Claude can draft, schedule and design posts for you.
- **Teams.** Workspaces, roles, per-member channel access and approvals.

## How it is built

| Part | Folder | Stack |
|---|---|---|
| Web app and API | `apps/web` | Next.js, React, Tailwind |
| Worker | `apps/worker` | Node.js: publishes posts, syncs comments, DMs and stats |
| Renderer | `apps/renderer` | Playwright: draws Studio designs to PNG on the server |
| TikTok photo host (optional) | `apps/tiktok-photo-host` | Node.js: serves photos TikTok pulls from your domain |
| Database, auth, storage, edge functions | `supabase` | Supabase (Postgres with row level security, Deno functions) |
| Self-hosting | `selfhost` | Docker Compose and a setup script |

Supabase can be a free Supabase Cloud project or Supabase's own self-hosted Docker stack. Nothing in this repository talks to a server you did not configure.

## Run your own

Follow **[SELF_HOSTING.md](SELF_HOSTING.md)**. The short version, on a Linux server with Docker:

```bash
git clone <this repository> sosial && cd sosial/selfhost
cp .env.example .env      # your Supabase project, your domain
./setup.sh                # database, settings and edge functions
docker compose up -d --build
```

Every feature is unlocked by default with no billing. To sell plans, add your own Stripe keys (see "Billing" in the guide).

## Develop

You need Node.js 22 and a Supabase project (Cloud or local) with the migrations applied.

```bash
cd apps/web
cp .env.example .env.local   # Supabase URL and anon key
npm install
npm run dev                  # http://localhost:3000
```

The worker runs on its own: `cd apps/worker && cp .env.example .env && npm install && npm run build && npm start`.

Checks that CI runs:

```bash
node scripts/scan-secrets.js
cd apps/web && npm run typecheck && npm test
cd apps/worker && npm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

Sosial is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it. If you run a modified version for other people over a network, you must offer them its source code under the same license.
