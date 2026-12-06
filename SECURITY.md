# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with it. You will get a reply as soon as possible, and credit in the fix if you want it.

## Scope

This repository is the Sosial software. Each Sosial server is run by its own operator, who is responsible for its configuration, keys and data. Problems with a specific server should go to whoever runs it.

## Keeping your install safe

- Keep `selfhost/.env` and `selfhost/functions.env` private. They hold your service role key and platform secrets.
- Never put the Supabase service role key in a browser, a mobile app or a public repository.
- Keep Supabase's database and gateway ports bound to `127.0.0.1` and reach them through your HTTPS proxy.
- Only turn on `AI_ALLOW_CUSTOM_BASE_URL` if you trust everyone who can edit workspace settings.
- Run `./setup.sh` and `docker compose up -d --build` after every update to get security fixes.
