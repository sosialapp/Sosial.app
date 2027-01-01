#!/usr/bin/env bash
# Sosial self-hosted setup: database migrations, settings and edge functions.
# Run it once after filling in .env, and again after every update (it is safe
# to repeat: migrations already applied are skipped).
#
#   cd selfhost && ./setup.sh
#
# Needs: bash, Node.js 18+ (for the Supabase CLI through npx), and either psql
# or Docker. For SUPABASE_MODE=self it must run on the machine that hosts the
# Supabase Docker stack.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
ENV_FILE="$HERE/.env"
FUNCTIONS_ENV="$HERE/functions.env"
SUPABASE_CLI="${SUPABASE_CLI:-npx --yes supabase}"

# Edge functions to leave out, space-separated with a space at each end,
# e.g. SKIP_FUNCTIONS=" inbox-copilot ". Everything else is installed.
SKIP_FUNCTIONS="${SKIP_FUNCTIONS:- }"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!! %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31mxx %s\033[0m\n' "$*" >&2; exit 1; }

[ -f "$ENV_FILE" ] || die "No selfhost/.env yet. Run: cp .env.example .env, then fill it in."

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

# ---------------------------------------------------------------- checks ----
need() { [ -n "${!1:-}" ] || die "$1 is empty in selfhost/.env"; }
need SUPABASE_MODE; need SUPABASE_URL; need SUPABASE_ANON_KEY
need SUPABASE_SERVICE_ROLE_KEY; need SUPABASE_DB_URL; need SITE_URL
case "$SUPABASE_MODE" in
  cloud) need SUPABASE_PROJECT_REF ;;
  self)  need SUPABASE_DOCKER_DIR
         [ -f "$SUPABASE_DOCKER_DIR/docker-compose.yml" ] || die "No docker-compose.yml in SUPABASE_DOCKER_DIR ($SUPABASE_DOCKER_DIR)" ;;
  *)     die "SUPABASE_MODE must be cloud or self" ;;
esac
command -v npx >/dev/null || die "Node.js (npx) is required for the Supabase CLI."
SITE_URL="${SITE_URL%/}"
SUPABASE_URL="${SUPABASE_URL%/}"

# ------------------------------------------------------ generated secrets ----
random_hex() {
  if command -v openssl >/dev/null; then openssl rand -hex 32
  else node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"; fi
}
set_env() {
  # Replace KEY=... in .env, or append it. Values with anything but plain
  # characters are single-quoted, so passwords survive both bash and compose.
  local key="$1" value="$2" tmp
  case "$value" in
    *"'"*) warn "Not writing $key to .env (it contains a single quote); set it by hand."; return ;;
    *[!A-Za-z0-9_./:@+-]*) value="'$value'" ;;
  esac
  if grep -q "^${key}=" "$ENV_FILE"; then
    tmp="$(mktemp)"
    KEY="$key" VALUE="$value" awk 'BEGIN { k = ENVIRON["KEY"] "="; v = ENVIRON["VALUE"] }
      index($0, k) == 1 { print k v; next } { print }' "$ENV_FILE" > "$tmp"
    cat "$tmp" > "$ENV_FILE" && rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}
for key in CRON_TOKEN INBOX_COPILOT_TOKEN LINK_STATS_SALT SOSIAL_RENDER_KEY; do
  if [ -z "${!key:-}" ]; then
    value="$(random_hex)"
    set_env "$key" "$value"
    printf -v "$key" '%s' "$value"
    echo "generated $key"
  fi
done

# ------------------------------------------- media storage and email ----
# Self-hosted Supabase: unless something else is set, keep media in its own
# Storage (through its S3 endpoint) and send alerts with its SMTP settings.
docker_env() {
  grep -E "^$1=" "$SUPABASE_DOCKER_DIR/.env" 2>/dev/null | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}
if [ "$SUPABASE_MODE" = self ]; then
  if [ -z "${S3_ENDPOINT:-}" ]; then
    s3_id="$(docker_env S3_PROTOCOL_ACCESS_KEY_ID)"
    s3_secret="$(docker_env S3_PROTOCOL_ACCESS_KEY_SECRET)"
    if [ -n "$s3_id" ] && [ -n "$s3_secret" ]; then
      S3_ENDPOINT="$SUPABASE_URL/storage/v1/s3"
      S3_REGION="$(docker_env REGION)"; S3_REGION="${S3_REGION:-local}"
      S3_ACCESS_KEY_ID="$s3_id"; S3_SECRET_ACCESS_KEY="$s3_secret"
      S3_BUCKET="${S3_BUCKET:-sosial-media}"
      for key in S3_ENDPOINT S3_REGION S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_BUCKET; do set_env "$key" "${!key}"; done
      echo "media storage: Supabase Storage ($S3_ENDPOINT)"
    fi
  fi
  if [ -z "${RESEND_API_KEY:-}${SMTP_HOST:-}" ] && [ -n "$(docker_env SMTP_HOST)" ]; then
    SMTP_HOST="$(docker_env SMTP_HOST)"; SMTP_PORT="$(docker_env SMTP_PORT)"
    SMTP_USER="$(docker_env SMTP_USER)"; SMTP_PASS="$(docker_env SMTP_PASS)"
    for key in SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS; do set_env "$key" "${!key}"; done
    from_addr="$(docker_env SMTP_ADMIN_EMAIL)"; from_name="$(docker_env SMTP_SENDER_NAME)"
    if [ -n "$from_addr" ] && { [ -z "${EMAIL_FROM:-}" ] || [ "$EMAIL_FROM" = "Sosial <notifications@example.com>" ]; }; then
      EMAIL_FROM="${from_name:-Sosial} <$from_addr>"; set_env EMAIL_FROM "$EMAIL_FROM"
    fi
    echo "alert emails: SMTP $SMTP_HOST (from Supabase's docker/.env)"
  fi
fi
[ -n "${S3_ENDPOINT:-}" ] || warn "No media storage set (S3_ENDPOINT in .env): uploading images and videos won't work until you set one. See SELF_HOSTING.md, \"Media storage\"."

# -------------------------------------------------------------- database ----
say "Applying database migrations"
(cd "$ROOT" && $SUPABASE_CLI db push --db-url "$SUPABASE_DB_URL" --include-all --yes)

run_psql() {
  if command -v psql >/dev/null; then
    psql "$SUPABASE_DB_URL" "$@"
  elif command -v docker >/dev/null; then
    docker run --rm -i --network host -v "$HERE:/selfhost:ro" postgres:17-alpine psql "$SUPABASE_DB_URL" "$@"
  else
    die "Install psql or Docker to finish the database settings."
  fi
}

say "Database settings (self-hosted mode, scheduled jobs)"
EDGE_BASE="${EDGE_BASE_URL:-$SUPABASE_URL}"
if command -v psql >/dev/null; then SQL_FILE="$HERE/setup.sql"; else SQL_FILE="/selfhost/setup.sql"; fi
run_psql -v edge_base="$EDGE_BASE" -v cron_token="$CRON_TOKEN" -v self_hosted="${SOSIAL_SELF_HOSTED:-1}" -v x_inbox="${X_INBOX:-1}" -f "$SQL_FILE"

# ------------------------------------------------- edge function secrets ----
say "Writing selfhost/functions.env (edge function settings)"
FUNCTION_KEYS="SITE_URL AI_BYO_ENABLED AI_ALLOW_CUSTOM_BASE_URL OPENAI_API_KEY OPENAI_MODEL
META_APP_ID META_APP_SECRET META_WEBHOOK_VERIFY_TOKEN IG_APP_ID IG_APP_SECRET THREADS_APP_ID THREADS_APP_SECRET
TT_CLIENT_KEY TT_CLIENT_SECRET TT_BUSINESS_CLIENT_ID TT_BUSINESS_CLIENT_SECRET TT_BUSINESS_REDIRECT_URI TT_BUSINESS_AUTH_URL YT_CLIENT_ID YT_CLIENT_SECRET LI_CLIENT_ID LI_CLIENT_SECRET
WHATSAPP_APP_ID WHATSAPP_APP_SECRET WHATSAPP_CONFIG_ID WHATSAPP_VERIFY_TOKEN WHATSAPP_OPEN WHATSAPP_TESTERS
PIN_CLIENT_ID PIN_CLIENT_SECRET X_CLIENT_ID X_CLIENT_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET
DROPBOX_APP_KEY DROPBOX_APP_SECRET MS_CLIENT_ID MS_CLIENT_SECRET MS_TENANT_ID
CANVA_CLIENT_ID CANVA_CLIENT_SECRET NOTION_CLIENT_ID NOTION_CLIENT_SECRET PEXELS_API_KEY UNSPLASH_ACCESS_KEY
S3_ENDPOINT S3_REGION S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_BUCKET
EMAIL_FROM RESEND_API_KEY SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS"
umask 077
{
  echo "# Generated by setup.sh from .env. Do not edit or commit."
  echo "DORMANCY_TOKEN=$CRON_TOKEN"
  echo "INBOX_COPILOT_TOKEN=$INBOX_COPILOT_TOKEN"
  echo "MEDIA_ENV=${MEDIA_ENV:-prod}"
  for key in $FUNCTION_KEYS; do
    value="${!key:-}"
    [ -n "$value" ] || continue
    # Single quotes keep $, spaces and <> literal for both readers of this file.
    case "$value" in
      *"'"*) warn "Skipping $key for the edge functions: it contains a single quote." ;;
      *[!A-Za-z0-9_./:@+-]*) echo "$key='$value'" ;;
      *) echo "$key=$value" ;;
    esac
  done
} > "$FUNCTIONS_ENV"
umask 022

FUNCTIONS=()
for dir in "$ROOT"/supabase/functions/*/; do
  name="$(basename "$dir")"
  case "$name" in _*) continue ;; esac
  case "$SKIP_FUNCTIONS" in *" $name "*) continue ;; esac
  FUNCTIONS+=("$name")
done

# ------------------------------------------------------- edge functions -----
if [ "$SUPABASE_MODE" = "cloud" ]; then
  say "Setting edge function secrets on project $SUPABASE_PROJECT_REF"
  (cd "$ROOT" && $SUPABASE_CLI secrets set --env-file "$FUNCTIONS_ENV" --project-ref "$SUPABASE_PROJECT_REF")

  say "Deploying ${#FUNCTIONS[@]} edge functions"
  (cd "$ROOT" && $SUPABASE_CLI functions deploy "${FUNCTIONS[@]}" --project-ref "$SUPABASE_PROJECT_REF")
else
  DEST="$SUPABASE_DOCKER_DIR/volumes/functions"
  say "Copying ${#FUNCTIONS[@]} edge functions into $DEST"
  mkdir -p "$DEST"
  rm -rf "$DEST/_shared" && cp -R "$ROOT/supabase/functions/_shared" "$DEST/_shared"
  for name in "${FUNCTIONS[@]}"; do
    rm -rf "${DEST:?}/$name" && cp -R "$ROOT/supabase/functions/$name" "$DEST/$name"
  done

  OVERRIDE="$SUPABASE_DOCKER_DIR/docker-compose.override.yml"
  SNIPPET="services:
  functions:
    env_file:
      - $FUNCTIONS_ENV
    environment:
      # Every Sosial function checks the caller itself; the global gate must be off.
      VERIFY_JWT: \"false\""
  if [ ! -f "$OVERRIDE" ]; then
    printf '# Added by Sosial selfhost/setup.sh\n%s\n' "$SNIPPET" > "$OVERRIDE"
    echo "wrote $OVERRIDE"
  elif ! grep -q "$FUNCTIONS_ENV" "$OVERRIDE"; then
    warn "You already have $OVERRIDE. Add this to it, then rerun ./setup.sh:"
    printf '%s\n' "$SNIPPET"
    exit 1
  fi

  say "Restarting the Supabase functions service"
  (cd "$SUPABASE_DOCKER_DIR" && docker compose up -d --force-recreate functions)
fi

# ----------------------------------------------------------------- done -----
say "Database and edge functions are ready."
cat <<EOF

Still to do (once):
  1. Supabase Auth URLs:
       Site URL:       $SITE_URL
       Redirect URLs:  $SITE_URL/**
     cloud: Dashboard > Authentication > URL Configuration
     self:  SITE_URL and ADDITIONAL_REDIRECT_URLS in $([ "$SUPABASE_MODE" = self ] && echo "$SUPABASE_DOCKER_DIR/.env" || echo "supabase/docker/.env"), then: docker compose up -d auth
  2. Sign-in emails: use the templates in supabase/email-templates
     (SELF_HOSTING.md, "Emails"), and set up SMTP for Supabase Auth.
  3. In each social platform's developer app, register the callback:
       $SITE_URL/auth.html
  4. Start Sosial:
       cd selfhost && docker compose up -d --build
  5. Sign up, then make yourself the admin (SELF_HOSTING.md, "Admin").
EOF
