<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app">
    <img src=".github/assets/banner.png" alt="Sosial: the agentic social media manager" width="100%">
  </a>
</p>

<h3 align="center">Sosial is an open-source, self-hosted agentic social media manager.</h3>

<p align="center">
  AI agents (Claude, ChatGPT or any MCP client) schedule posts to 18 networks, reply to comments and DMs, and run your link-in-bio shop.<br>
  An open-source alternative to Buffer, Hootsuite and Linktree. Your server, your domain, your AI key.
</p>

<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml"><img src="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-1C1A14?style=flat-square" alt="License: AGPL-3.0"></a>
  <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-ready-D97757?style=flat-square&logo=anthropic&logoColor=white" alt="MCP ready"></a>
  <a href="https://github.com/sosialapp/Sosial.app/stargazers"><img src="https://img.shields.io/github/stars/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="GitHub stars"></a>
  <a href="https://github.com/sosialapp/Sosial.app/commits/main"><img src="https://img.shields.io/github/last-commit/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="Last commit"></a>
  <a href="SELF_HOSTING.md"><img src="https://img.shields.io/badge/self--host-Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Self-host with Docker"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-22C55E?style=flat-square" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#-built-for-ai-agents"><b>For AI agents</b></a> ·
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="SELF_HOSTING.md"><b>Self-hosting guide</b></a> ·
  <a href="docs/mcp.md"><b>MCP reference</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>
</p>

<!--
  DEMO VIDEO: open this file in GitHub's web editor, put the cursor on the empty
  line below this comment and drag an .mp4 (10 MB max on a free account) into it.
  GitHub uploads it and pastes a https://github.com/user-attachments/... link
  that plays right here in the README. Then delete this comment.
-->

<br>

## 🤖 Built for AI agents

Sosial is a social media manager your AI agent can actually operate. Every Sosial server ships a **Model Context Protocol (MCP) server** with 20+ tools, so Claude, ChatGPT, Cursor, OpenBot or any MCP client can work your workspace the way a teammate would.

**Just ask:**

> 💬 *"What's going out on my channels this week? Move anything on Friday to Monday 9am."*
>
> 💬 *"Read our content bank, then draft three LinkedIn posts about the spring launch in our brand voice."*
>
> 💬 *"Design a carousel from the 'Tips' template, render it, and schedule it to Instagram and TikTok for tomorrow."*
>
> 💬 *"Find unanswered comments from today and draft replies for me to approve."*

**What your agent can do**

| Area | Tools |
|---|---|
| ✍️ Posts | `create_post`, `update_post`, `get_post`, `delete_post` |
| 🗓️ Scheduling | `schedule_post`, `unschedule_post`, `get_scheduled_posts` |
| 📡 Channels and media | `get_channels`, `get_channel_status`, `get_media` |
| 💬 Comments | `list_comments`, `reply_to_comment` |
| 🧠 Content bank (brand memory) | `list_content_banks`, `search_content_bank`, `read_content_bank`, `add_to_content_bank` |
| 🎨 Studio designs | `list_design_templates`, `create_design`, `render_design`, `post_design` |
| 👥 Teams | `list_teams` |

**Connect in a minute.** Point any MCP client at `https://your-domain.com/api/mcp`. Clients that support OAuth (such as Claude's custom connectors) sign in through a consent screen, with no key to copy. Others use a workspace API key:

```json
{
  "mcpServers": {
    "sosial": {
      "type": "http",
      "url": "https://your-domain.com/api/mcp",
      "headers": { "Authorization": "Bearer <your-workspace-api-key>" }
    }
  }
}
```

**Safe by design.** Agents get power without the footguns:

- 🔐 **Scoped access.** Each key or OAuth grant gets only the scopes you tick (`posts:write`, `posts:schedule`, `comments:write` and more). Deleting is off by default.
- ✋ **Confirmation for risky moves.** Deleting, unscheduling, public replies and edits to posts going out soon need an explicit confirm step.
- 🔁 **Idempotent and rate limited.** Retries never double-post, and every tool call is logged without its content.
- 🏠 **Team-bound.** The server decides which workspace a key can touch; tool arguments can never widen it.

The full reference, with scopes, error codes and example prompts, is in **[docs/mcp.md](docs/mcp.md)**. Prefer plain HTTP? The same actions are on the REST API under `/api/v1`.

## 🧠 AI inside the app, with your own key

You don't need an outside agent to get help. Sosial has AI built in, running on **your** provider: OpenAI, Anthropic, Gemini, OpenRouter, or a local model through Ollama, LM Studio or vLLM. Keys stay encrypted in your database.

- 📨 **Inbox copilot.** Replies to comments and DMs using the facts and voice in your content bank. Keep it on drafts for you to approve, or let it send on its own with daily caps and checks so it never answers old threads, steps on a teammate or loops with another bot.
- ⚙️ **Auto-reply rules.** Answer keyword comments and messages on their own, around the clock.
- ✍️ **Write with AI.** Turn a rough thought into a post for each network, in the tone you pick.
- 🎨 **Design with AI.** Generate Studio post cards and carousels, then export them or post them directly.

## 🧰 Everything else you need

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🗓️ Composer, calendar and queue</h3>
      <img src=".github/assets/feature-publish.webp" width="100%" alt="The Sosial composer, calendar and approval queue">
      Write once, tailor each network, then schedule or post now. Drag posts around a month, week, day or list view.
    </td>
    <td width="50%" valign="top">
      <h3>💬 Unified inbox</h3>
      <img src=".github/assets/feature-inbox.webp" width="100%" alt="Comments and DMs from several networks in the Sosial inbox">
      Read, reply to and moderate comments from Facebook, Instagram, Threads, X, Bluesky, Mastodon and YouTube, and DMs from Facebook, Instagram, X, Bluesky and Mastodon, all in one place. X uses your own X API plan (<a href="SELF_HOSTING.md#x">details</a>).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔗 Profile link</h3>
      <img src=".github/assets/feature-link.webp" width="100%" alt="Sosial profile link pages in four themes">
      A link-in-bio page at <code>your-domain/@name</code> with themes, blocks, analytics, QR codes and shareable templates.
    </td>
    <td width="50%" valign="top">
      <h3>🛍️ Shop</h3>
      <img src=".github/assets/feature-shop.webp" width="100%" alt="Products with Buy buttons on a Sosial profile link">
      Sell digital files and products right on a profile link, paid out through Stripe Connect.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🗂️ Content bank</h3>
      <img src=".github/assets/feature-bank.webp" width="100%" alt="The Sosial content bank with a brand profile, notes and media">
      Save ideas, notes, links and media. It doubles as the memory your AI and your agents draw on.
    </td>
    <td width="50%" valign="top">
      <h3>👥 Teams</h3>
      <img src=".github/assets/feature-team.webp" width="100%" alt="Team members, roles and a post waiting for approval">
      Workspaces, roles, per-member channel access and approval flows before anything goes live.
    </td>
  </tr>
</table>

Everything is unlocked: no plans, no seat limits, no "upgrade to post". Add your own Stripe keys only if you want to sell plans to others.

## 🌐 Publish everywhere

<table>
  <tr>
    <td align="center"><b>Instagram</b></td>
    <td align="center"><b>TikTok</b></td>
    <td align="center"><b>YouTube</b></td>
    <td align="center"><b>Facebook</b></td>
    <td align="center"><b>Threads</b></td>
    <td align="center"><b>X</b></td>
  </tr>
  <tr>
    <td align="center"><b>LinkedIn</b></td>
    <td align="center"><b>Pinterest</b></td>
    <td align="center"><b>Bluesky</b></td>
    <td align="center"><b>Mastodon</b></td>
    <td align="center"><b>Telegram</b></td>
    <td align="center"><b>Discord</b></td>
  </tr>
  <tr>
    <td align="center"><b>WordPress</b></td>
    <td align="center"><b>Ghost</b></td>
    <td align="center"><b>Dev.to</b></td>
    <td align="center"><b>Hashnode</b></td>
    <td align="center"><b>VK</b></td>
    <td align="center"><b>Google Business</b></td>
  </tr>
</table>

## 🚀 Quick start

On a Linux server with Docker:

```bash
git clone https://github.com/sosialapp/Sosial.app.git sosial && cd sosial/selfhost
cp .env.example .env      # your Supabase project and your domain
./setup.sh                # database, settings and edge functions
docker compose up -d --build
```

Put HTTPS in front of port 3000, open your domain and create an account. Then connect your agent to `https://your-domain.com/api/mcp`. The full walkthrough, including connecting each social platform, storage, email, admin access and billing, is in **[SELF_HOSTING.md](SELF_HOSTING.md)**.

## 🏗️ How it's built

<p>
  <img src="https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js">
  <img src="https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind-0EA5E9?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/Supabase-3FCF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase">
  <img src="https://img.shields.io/badge/Postgres-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="Postgres">
  <img src="https://img.shields.io/badge/MCP-D97757?style=flat-square&logo=anthropic&logoColor=white" alt="Model Context Protocol">
  <img src="https://img.shields.io/badge/Playwright-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright">
</p>

| Part | Folder | What it does |
|---|---|---|
| Web app, API and MCP server | `apps/web` | Next.js, React and Tailwind: the app, the REST API, the MCP server and its OAuth |
| Worker | `apps/worker` | Node.js: publishes posts, syncs comments, DMs and stats, runs AI replies and auto-replies |
| Renderer | `apps/renderer` | Playwright: draws Studio designs to PNG on the server |
| TikTok photo host (optional) | `apps/tiktok-photo-host` | Node.js: serves photos TikTok pulls from your domain |
| Database, auth, storage, functions | `supabase` | Postgres with row level security, Deno edge functions |
| Self-hosting | `selfhost` | Docker Compose and a setup script |

Nothing in this repository talks to a server you did not configure.

## 🧑‍💻 Develop

You need Node.js 22 and a Supabase project (Cloud or local) with the migrations applied.

```bash
cd apps/web
cp .env.example .env.local   # Supabase URL and anon key
npm install
npm run dev                  # http://localhost:3000, MCP at /api/mcp
```

The worker runs on its own:

```bash
cd apps/worker && cp .env.example .env && npm install && npm run build && npm start
```

Checks that CI runs:

```bash
node scripts/scan-secrets.js
cd apps/web && npm run typecheck && npm test
cd apps/worker && npm test
```

## 🤝 Contributing

Bug reports, ideas, new MCP tools and pull requests are all welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** before opening a pull request, and report security issues privately as described in **[SECURITY.md](SECURITY.md)**.

If Sosial is useful to you, a ⭐ on the repo helps other people find it.

## 📄 License

Sosial is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it. If you run a modified version for other people over a network, you must offer them its source code under the same license.

<p align="center">
  <br>
  <img src=".github/assets/sosial-app-icon.svg" width="48" alt="Sosial">
</p>
