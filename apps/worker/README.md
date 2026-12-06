# sosial-worker

Long-running publish worker. Claims jobs from Supabase `job_queue`
via the `claim_job` / `complete_job` RPCs (see `supabase/migrations`) and
runs them.

Near-dependency-free: plain Node 20 `fetch`, no pg driver, no framework —
plus `sharp` for server-side image normalization .
SKIP LOCKED lives in SQL so multiple replicas never double-claim.

## Run locally

```powershell
Copy-Item apps/worker/.env.example apps/worker/.env  # fill staging values
npm run build --prefix apps/worker   # or: npx tsc -p apps/worker
node apps/worker/dist/index.js
```

`npm run typecheck --prefix apps/worker` must stay clean.

## Contract (frozen by the P2/P3 migrations)

- `claim_job(worker_id)` — oldest due `queued` job as `running`, else null.
- `complete_job(job_id, ok, err)` — `done`, or requeue with exponential
  backoff (`dead` when attempts run out).
- `enqueue_due_posts()` (pg_cron, every minute) feeds `publish_target` jobs
  with `idempotency_key = 'publish_target:<target_id>'`.
- `enqueue_expiring_tokens()` (pg_cron, every 15 min) feeds `refresh_token`
  jobs for channels expiring within the hour (P18).
- `enqueue_daily_snapshots()` (pg_cron, daily 05:20 UTC) feeds
  `snapshot_analytics` jobs — one per connected channel per day (P19).
- `unique(post_targets.post_id, channel_id)` is the double-post guard.

## Implemented job kinds

- `publish_target` — all ten providers (Facebook, Instagram, Threads, X,
  Bluesky, Mastodon, LinkedIn, YouTube, TikTok, Pinterest), text + photo +
  video, threads as reply chains where the platform supports them.
- `refresh_token` — proactive rotation for tiktok/x/linkedin/pinterest/
  youtube/bluesky; auth-dead channels are marked `expired` for reconnect.
- `snapshot_analytics` — per-post engagement (likes/comments/shares/views)
  pulled by remote id into `post_stats` for every provider that exposes a
  read API (TikTok has none and is skipped as a no-op).
- `sync_avatars`, `send_push`, `send_invite`.
- `cleanup_media` — explicit-deletion sweep. Deletes the bytes + row for media
  the user removed, and clears abandoned/failed uploads. Media is retained
  permanently — there is no time-based expiry; post text is kept forever too.

## Deploy

`selfhost/docker-compose.yml` builds and runs the worker next to the web app
(see SELF_HOSTING.md). It needs `WORKER_SUPABASE_URL` and
`WORKER_SERVICE_ROLE_KEY`; the service role key never leaves the server.
