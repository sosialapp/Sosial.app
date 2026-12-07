<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
      <img src=".github/assets/banner-light.png" alt="Sosial: your social media, on your server" width="100%">
    </picture>
  </a>
</p>

<h3 align="center">The open-source social media manager you run yourself.</h3>

<p align="center">
  Plan, write and publish to 18 networks from one calendar. Answer every comment and DM from one inbox.<br>
  Give everyone a link-in-bio page with a shop. Your server, your domain, your AI key.
</p>

<p align="center">
  <a href="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml"><img src="https://github.com/sosialapp/Sosial.app/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-1C1A14?style=flat-square" alt="License: AGPL-3.0"></a>
  <a href="https://github.com/sosialapp/Sosial.app/stargazers"><img src="https://img.shields.io/github/stars/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="GitHub stars"></a>
  <a href="https://github.com/sosialapp/Sosial.app/commits/main"><img src="https://img.shields.io/github/last-commit/sosialapp/Sosial.app?style=flat-square&color=FDBE01" alt="Last commit"></a>
  <a href="SELF_HOSTING.md"><img src="https://img.shields.io/badge/self--host-Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Self-host with Docker"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-22C55E?style=flat-square" alt="PRs welcome"></a>
</p>

<p align="center">
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="SELF_HOSTING.md"><b>Self-hosting guide</b></a> ·
  <a href="docs/mcp.md"><b>MCP for AI agents</b></a> ·
  <a href="CONTRIBUTING.md"><b>Contributing</b></a> ·
  <a href="https://github.com/sosialapp/Sosial.app/issues"><b>Report a bug</b></a>
</p>

<!--
  DEMO VIDEO: open this file in GitHub's web editor, put the cursor on the empty
  line below this comment and drag an .mp4 (10 MB max on a free account) into it.
  GitHub uploads it and pastes a https://github.com/user-attachments/... link
  that plays right here in the README. Then delete this comment.
-->

<br>

## ✨ Why Sosial

Most social tools rent you a seat on someone else's server. Sosial is the whole product, open source, ready to run on yours.

- 🏠 **Self-hosted.** One `docker compose up` on any Linux server, with Supabase Cloud's free plan or your own Supabase.
- 🔓 **Everything unlocked.** No plans, no seat limits, no "upgrade to post". Add your own Stripe keys only if you want to sell plans.
- 🔑 **Bring your own AI.** OpenAI, Anthropic, Gemini, OpenRouter, or a local model through Ollama, LM Studio or vLLM. Keys stay encrypted in your database.
- 🤖 **Built for agents.** A REST API and an MCP server, so Claude and other assistants can draft, schedule and design posts for you.
- 🛡️ **Your data stays put.** Nothing in this repository talks to a server you did not configure.

## 🧰 What's inside

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🗓️ Composer, calendar and queue</h3>
      Write once, tailor each network, then schedule or post now. Drag posts around a month, week, day or list view.
    </td>
    <td width="50%" valign="top">
      <h3>💬 Unified inbox</h3>
      Comments and DMs from every connected account in one place, with an AI copilot that drafts replies and keyword auto-reply rules.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔗 Profile link</h3>
      A link-in-bio page at <code>your-domain/@name</code> with themes, blocks, analytics, QR codes and shareable templates.
    </td>
    <td width="50%" valign="top">
      <h3>🛍️ Shop</h3>
      Sell digital files and products right on a profile link, paid out through Stripe Connect.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🎨 Studio</h3>
      Design screenshot-style post cards and carousels. Export them as images or post them directly.
    </td>
    <td width="50%" valign="top">
      <h3>🗂️ Content bank</h3>
      Save ideas, notes, links and media as they come, and turn them into posts later.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>⚡ Automation and API</h3>
      Workspace API keys, a REST API and an <a href="docs/mcp.md">MCP server</a> for AI assistants.
    </td>
    <td width="50%" valign="top">
      <h3>👥 Teams</h3>
      Workspaces, roles, per-member channel access and approval flows before anything goes live.
    </td>
  </tr>
</table>

<!--
  SCREENSHOTS: add images of the calendar, inbox, profile link and Studio to
  .github/assets/ and show them here, for example:
  <p align="center"><img src=".github/assets/inbox.png" width="49%"> <img src=".github/assets/profile-link.png" width="49%"></p>
-->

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

Put HTTPS in front of port 3000, open your domain and create an account. The full walkthrough, including connecting each social platform, storage, email, admin access and billing, is in **[SELF_HOSTING.md](SELF_HOSTING.md)**.

## 🏗️ How it's built

<p>
  <img src="https://img.shields.io/badge/Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js">
  <img src="https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Tailwind-0EA5E9?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
  <img src="https://img.shields.io/badge/Supabase-3FCF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase">
  <img src="https://img.shields.io/badge/Postgres-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="Postgres">
  <img src="https://img.shields.io/badge/Deno-000000?style=flat-square&logo=deno&logoColor=white" alt="Deno">
  <img src="https://img.shields.io/badge/Playwright-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright">
</p>

| Part | Folder | What it does |
|---|---|---|
| Web app and API | `apps/web` | Next.js, React and Tailwind: the app, the REST API and the MCP server |
| Worker | `apps/worker` | Node.js: publishes posts, syncs comments, DMs and stats |
| Renderer | `apps/renderer` | Playwright: draws Studio designs to PNG on the server |
| TikTok photo host (optional) | `apps/tiktok-photo-host` | Node.js: serves photos TikTok pulls from your domain |
| Database, auth, storage, functions | `supabase` | Postgres with row level security, Deno edge functions |
| Self-hosting | `selfhost` | Docker Compose and a setup script |

## 🧑‍💻 Develop

You need Node.js 22 and a Supabase project (Cloud or local) with the migrations applied.

```bash
cd apps/web
cp .env.example .env.local   # Supabase URL and anon key
npm install
npm run dev                  # http://localhost:3000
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

Bug reports, ideas and pull requests are all welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** before opening a pull request, and report security issues privately as described in **[SECURITY.md](SECURITY.md)**.

If Sosial is useful to you, a ⭐ on the repo helps other people find it.

## 📄 License

Sosial is free software under the [GNU Affero General Public License v3.0](LICENSE). You may use, change and share it. If you run a modified version for other people over a network, you must offer them its source code under the same license.

<p align="center">
  <br>
  <img src=".github/assets/sosial-app-icon.svg" width="48" alt="Sosial">
</p>
