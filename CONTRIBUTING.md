# Contributing to Sosial

Thanks for helping. Bug reports, fixes, new network adapters, translations and docs are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Security problems go through [SECURITY.md](SECURITY.md), never a public issue.

## Setup

See "Develop" in the [README](README.md). Use your own Supabase project and your own developer apps for each social network. Never use someone else's keys, and never commit real ones.

## Making a change

1. Fork the repository and create a branch from `main`.
2. Keep the change focused: one fix or feature per pull request.
3. Database changes go in a new file in `supabase/migrations` named `<timestamp>_<short_name>.sql`. Never edit a migration that is already merged. Every new table needs row level security and policies.
4. Secrets come from the environment only. Add new settings to `selfhost/.env.example` (empty) and to `selfhost/docker-compose.yml` or `selfhost/setup.sh`, and document them in `SELF_HOSTING.md`.
5. Add or update tests next to the code you change (`*.test.ts`, run by Vitest).
6. Run the checks before pushing:

   ```bash
   node scripts/scan-secrets.js
   cd apps/web && npm run typecheck && npm test
   cd apps/worker && npm test
   ```

7. Open the pull request with what changed, why, and how you tested it. Screenshots help for UI changes.

## Style

- TypeScript everywhere; keep `strict` clean.
- Follow the patterns already in the file you are editing.
- User-facing text: short, plain sentences.

## License of contributions

Sosial is licensed under the [GNU AGPL v3](LICENSE). By opening a pull request you agree that your contribution is licensed under the same terms.
