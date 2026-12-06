# Sosial web

The Next.js app: composer, calendar, queue, inbox, profile links, Studio, settings, admin, the REST API (`/api/v1`) and the MCP server (`/api/mcp`). It talks to Supabase with the signed-in user's session, so row level security decides what each person can see. The worker (`apps/worker`) publishes what the app schedules.

## Run it

```bash
cp .env.example .env.local     # your Supabase URL and anon key
npm install
npm run dev                    # http://localhost:3000
```

`NEXT_PUBLIC_SITE_URL` must match where the app runs so sign-in redirects come back correctly. In Supabase, Auth > URL Configuration, add `http://localhost:3000/auth/callback` (and your production `https://<your domain>/auth/callback`).

Google sign-in needs the Google provider enabled in Supabase (Auth > Providers). Email sign-in works without it.

## Settings

Everything comes from the environment; see `.env.example` and `src/lib/instance.ts`.

- `NEXT_PUBLIC_*` values are inlined at build time, so changing one needs a rebuild.
- `SUPABASE_SERVICE_ROLE_KEY`, Stripe keys and the `S3_*` storage keys are server-only runtime values.
- Files sold on link pages live in the media store: `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` (any S3-compatible service, Supabase Storage included). `S3_ENDPOINT` is also read at build time so `next/image` accepts its host.
- Optional bot check: `NEXT_PUBLIC_CAPTCHA_PROVIDER` (`turnstile` or `hcaptcha`), `NEXT_PUBLIC_CAPTCHA_SITE_KEY` and `CAPTCHA_SECRET_KEY` guard sign-up and Google sign-in. With either key missing the check is off.

## Deploy

`selfhost/docker-compose.yml` builds this folder's `Dockerfile` (a Next.js standalone image). Build it on Linux: `sharp` ships a platform-specific binary. Health probe: `/api/health`. Full guide: [SELF_HOSTING.md](../../SELF_HOSTING.md).

## Checks

```bash
npm run typecheck
npm test
npm run build
```
