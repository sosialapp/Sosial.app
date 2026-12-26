<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app">
    <img src=".github/assets/banner.png" alt="Sosial: the agentic social media manager" width="100%">
  </a>
</p>

<h1 align="center">Sosial: the open-source agentic social media manager</h1>

<p align="center">
  <b>Self-hosted social media scheduler, unified inbox and link-in-bio shop, with a built-in MCP server.</b><br>
  AI agents (Claude, ChatGPT, Cursor or any MCP client) schedule posts to 18 networks, reply to comments and DMs, and run your profile link.<br>
  A free, open-source alternative to Buffer, Hootsuite, Later and Linktree. Your server, your domain, your AI key.
</p>

<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml"><img src="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-1C1A14?style=flat-square" alt="License: AGPL-3.0"></a>
  <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-ready-D97757?style=flat-square&logo=anthropic&logoColor=white" alt="MCP ready"></a>
  <a href="https://github.com/sosialapp/Sosial.app/stargazers"><img src="https://img.shields.io/github/stars/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="GitHub stars"></a>
  <a href="https://github.com/sosialapp/Sosial.app/commits/main"><img src="https://img.shields.io/github/last-commit/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="Last commit"></a>
  <a href="https://github.com/sosialapp/Sosial.app/releases/latest"><img src="https://img.shields.io/github/v/release/sosialapp/Sosial.app?style=flat-square&color=FDBE01&label=release" alt="Latest release"></a>
  <a href="SELF_HOSTING.md"><img src="https://img.shields.io/badge/self--host-Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Self-host with Docker"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-22C55E?style=flat-square" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#-built-for-ai-agents"><b>For AI agents</b></a> ·
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="#-how-sosial-compares"><b>Compare</b></a> ·
  <a href="#-faq"><b>FAQ</b></a> ·
  <a href="SELF_HOSTING.md"><b>Self-hosting guide</b></a> ·
  <a href="docs/mcp.md"><b>MCP reference</b></a> ·
  <a href="CHANGELOG.md"><b>What's new</b></a>
</p>

<p align="center">
  <sub>Actively maintained: new features from the hosted Sosial service land here every week. Watch → Custom → Releases to hear about each one.</sub>
</p>

<!--
  DEMO VIDEO: open this file in GitHub's web editor, put the cursor on the empty
  line below this comment and drag an .mp4 (10 MB max on a free account) into it.
  GitHub uploads it and pastes a https://github.com/user-attachments/... link
  that plays right here in the README. Then delete this comment.
-->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/app-dark.webp">
    <img src=".github/assets/app-light.webp" alt="The Sosial calendar with the menu on the left and a month of planned posts" width="100%">
  </picture>
</p>

<br>

## What is Sosial?

**Sosial is a free, open-source (AGPL-3.0) social media management platform that you host on your own server and that AI agents can operate.** It combines a post scheduler for 18 networks (Instagram, TikTok, YouTube, LinkedIn, X, Threads, Bluesky and more), a unified inbox for comments and DMs with AI replies, a link-in-bio page with a built-in shop, and a content bank that stores your brand voice. A built-in Model Context Protocol (MCP) server lets Claude, ChatGPT and other agents do this work for you, with scoped permissions and confirmation steps.

**Who it's for:**

- 🎬 **Creators** who want scheduling, a profile link and a shop in one place, without paying per channel.
- 🏢 **Agencies and teams** that manage many brands and need roles, approvals and per-member channel access.
- 🤖 **AI and automation builders** who want an agent to post, reply and plan content through MCP or a REST API.
- 🔒 **Privacy-minded businesses** that want their social data, tokens and AI keys on infrastructure they control.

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
- ⚙️ **Auto-reply rules.** Answer keyword comments and messages on their own, around the clock. Build a rule as a simple flow, for every post or only the posts you pick.
- ✍️ **Write with AI.** Turn a rough thought into a post for each network, in the tone you pick.
- 🎨 **Design with AI.** Generate Studio post cards and carousels, then export them or post them directly.

## 🧰 Everything else you need

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🗓️ Composer, calendar and queue</h3>
      <img src=".github/assets/feature-publish.webp" width="100%" alt="The Sosial calendar with a month of planned posts">
      Write once, tailor each network, then schedule or post now. Drag posts around a month, week, day or list view.
    </td>
    <td width="50%" valign="top">
      <h3>💬 Unified inbox</h3>
      <img src=".github/assets/feature-inbox.webp" width="100%" alt="Messages from several networks in the Sosial inbox">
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
      <img src=".github/assets/feature-bank.webp" width="100%" alt="The Sosial content bank with saved notes and posts">
      Save ideas, notes, links and media. It doubles as the memory your AI and your agents draw on.
    </td>
    <td width="50%" valign="top">
      <h3>👥 Teams</h3>
      <img src=".github/assets/feature-team.webp" width="100%" alt="Team members and their roles">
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

**Substack** works with one tap. It has no posting API, so at post time Sosial reminds you and opens Substack with your text filled in. You press Post.

## 🆚 How Sosial compares

Most teams stitch together a scheduler, a link-in-bio tool and, for automation, a posting API. Sosial covers all three in one self-hosted app.

| | **Sosial** | Hosted schedulers<br><sub>Buffer, Hootsuite, Later</sub> | Link-in-bio tools<br><sub>Linktree, Beacons</sub> | Posting APIs<br><sub>Zernio, Ayrshare</sub> |
|---|---|---|---|---|
| Open source and self-hostable | ✅ AGPL-3.0 | ❌ | ❌ | ❌ |
| Your data and tokens on your server | ✅ | ❌ | ❌ | ❌ |
| Schedule posts to many networks | ✅ 18 networks | ✅ | ❌ | ✅ through code |
| Unified inbox for comments and DMs | ✅ | Varies by plan | ❌ | Varies |
| AI replies in your brand voice | ✅ with your own AI key | Varies by plan | ❌ | Build it yourself |
| Link-in-bio page with a shop | ✅ | Some | ✅ | ❌ |
| MCP server for AI agents | ✅ built in, OAuth or API key | Varies | Varies | Varies |
| Price | Free, unlimited channels and seats | Per channel or per seat | Free tier, paid upgrades | Per profile or usage |

Comparing open-source options such as Postiz or Mixpost? The difference is scope: Sosial puts publishing, the inbox with AI replies, the profile link and shop, the content bank and an agent-ready MCP server in one AGPL app on one Postgres database.

## 🚀 Quick start

On a Linux server with Docker:

```bash
git clone https://github.com/sosialapp/Sosial.app.git sosial && cd sosial/selfhost
cp .env.example .env      # your Supabase project and your domain
./setup.sh                # database, settings and edge functions
docker compose up -d --build
```

Put HTTPS in front of port 3000, open your domain and create an account. Then connect your agent to `https://your-domain.com/api/mcp`. The full walkthrough, including connecting each social platform, storage, email, admin access and billing, is in **[SELF_HOSTING.md](SELF_HOSTING.md)**.

## ⚡ Don't want to host it? Use the Sosial API

Building your own app and only need posting, comments and DMs? The **[Sosial API](https://api.sosial.app)** is our hosted, pay as you go service. No server to run, and no app review to pass at each network. Discord uses your own bot.

- **One request, ten networks:** Instagram, Facebook, Threads, TikTok, X, YouTube, LinkedIn, Pinterest, Telegram and Discord.
- **No monthly fee.** Add credit from $2 and pay for what you use. Connecting accounts is free, and failed calls are never charged.
- **Comments, DMs, analytics and signed webhooks** with the same key.

```bash
curl -X POST https://api.sosial.app/v2/posts \
  -H "Authorization: Bearer $SOSIAL_PAYG_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: my-post-001" \
  -d '{
    "content": "Hello from the Sosial API",
    "platforms": [{ "platform": "linkedin", "accountId": "ACCOUNT_ID" }],
    "publishNow": true
  }'
```

**[Get an API key](https://api.sosial.app/console)** · **[Prices](https://api.sosial.app/pricing)** · **[Docs](https://api.sosial.app/docs)**

<sub>The hosted API is a separate paid product and its code is not part of this repository. Self-hosted Sosial stays free, with its own REST API and MCP server.</sub>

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

## ❓ FAQ

### Is Sosial free?

Yes. Sosial is free and open source under AGPL-3.0. When you self-host it, every feature is unlocked, with no plans, channel limits or seat limits. You only pay for your own server, Supabase and AI usage.

### Is Sosial an open-source alternative to Buffer, Hootsuite or Later?

Yes. Sosial schedules and publishes posts to 18 networks from a composer, calendar and approval queue, like Buffer, Hootsuite or Later, but you run it on your own server. It also includes a unified inbox, a link-in-bio shop and an MCP server for AI agents.

### Is there an open-source Linktree alternative with a shop?

Sosial's profile link is one. Each profile gets a link-in-bio page at `your-domain/@name` with themes, blocks, analytics and QR codes, and you can sell digital files and products on it, paid out through Stripe Connect.

### How do I let Claude or ChatGPT post to my social media?

Add your Sosial server as an MCP connector at `https://your-domain.com/api/mcp`. Claude and ChatGPT sign in through an OAuth consent screen; other MCP clients use a scoped workspace API key. The agent can then draft, schedule and reschedule posts, reply to comments and read your content bank. See [docs/mcp.md](docs/mcp.md).

### Which social networks does Sosial support?

Instagram, TikTok, YouTube, Facebook, Threads, X, LinkedIn, Pinterest, Bluesky, Mastodon, Telegram, Discord, WordPress, Ghost, Dev.to, Hashnode, VK and Google Business. Substack works with one tap: Sosial reminds you and fills in the text, and you press Post. Comments are synced from Facebook, Instagram, Threads, X, Bluesky, Mastodon and YouTube, and DMs from Facebook, Instagram, X, Bluesky and Mastodon.

### Can Sosial reply to comments and DMs automatically?

Yes. The inbox copilot writes replies from the facts and voice in your content bank. You can keep it on drafts for approval or let it send on its own, with daily caps and checks that stop it answering old threads, stepping on a teammate or looping with another bot. Keyword auto-reply rules also run around the clock.

### Which AI models work with Sosial?

Any model from OpenAI, Anthropic, Gemini or OpenRouter, using your own key, or a local model through an OpenAI-compatible server such as Ollama, LM Studio or vLLM. Keys are stored encrypted in Supabase Vault and used only by your server.

### What do I need to self-host Sosial?

A Linux server with Docker (2 GB RAM is enough with Supabase Cloud, 4 GB or more if you also self-host Supabase), a domain with HTTPS, and a Supabase project. Networks that use OAuth, such as Meta, TikTok, YouTube and LinkedIn, need a free developer app on their side. The steps are in [SELF_HOSTING.md](SELF_HOSTING.md).

### Does Sosial post TikTok photo carousels?

Yes. TikTok photo posts work once you set `TT_PHOTO_HOST`, because TikTok pulls photos from a domain you have verified. The optional `apps/tiktok-photo-host` service serves them for you.

### Does Sosial have a REST API?

Yes. Posts, scheduling, channels and the content bank are available over plain HTTP under `/api/v1`, with the same workspace API keys and scopes as the MCP server.

### Can I use Sosial for clients or a business?

Yes. You can run Sosial for your own brands or for clients. Under AGPL-3.0, if you modify Sosial and let other people use it over a network, you must offer them the modified source code under the same license.

### Is my data private?

Your posts, tokens, inbox and analytics live in your own database. Nothing in this repository talks to a server you did not configure.

## 📄 License

Sosial is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it. If you run a modified version for other people over a network, you must offer them its source code under the same license.

<p align="center">
  <br>
  <img src=".github/assets/sosial-app-icon.svg" width="48" alt="Sosial">
</p>
