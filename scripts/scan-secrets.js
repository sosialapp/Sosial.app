#!/usr/bin/env node
/**
 * Secret scan: fails CI when something that looks like a real credential is
 * committed. Every key in Sosial comes from the environment (selfhost/.env,
 * edge function secrets), so a literal key in source is always a mistake.
 *
 * Run: node scripts/scan-secrets.js
 * .env files are gitignored and skipped; *.env.example files are scanned and
 * must only hold empty values or placeholders.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'out', 'coverage']);
const SKIP_FILES = new Set(['package-lock.json']);
const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.md', '.sql',
  '.toml', '.yml', '.yaml', '.sh', '.env', '.example', '.txt',
]);

// Provider-issued credential shapes. Each must never appear literally.
const ISSUED = [
  ['Stripe live key', /\b(sk|rk)_live_[A-Za-z0-9]{16,}/],
  ['Stripe webhook secret', /\bwhsec_[A-Za-z0-9]{24,}/],
  ['OpenAI key', /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{24,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Google OAuth secret', /\bGOCSPX-[A-Za-z0-9_-]{10,}/],
  ['GitHub token', /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{30,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abpors]-[A-Za-z0-9-]{10,}/],
  ['Resend key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
  ['Private key', /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/],
  // A signed Supabase JWT (anon or service role) for a real project.
  ['Supabase JWT', /\beyJhbGciOi[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/],
];

// NAME_SECRET=value lines in example env files must stay empty or placeholders.
const ASSIGN = /^\s*([A-Z0-9_]*(SECRET|API_KEY|ACCESS_KEY|PRIVATE_KEY|SERVICE_ROLE_KEY|ANON_KEY|PASSWORD|TOKEN|SALT)[A-Z0-9_]*)\s*=\s*['"]?([^'"\s#]+)/;
const PLACEHOLDER = /^(PASTE_|YOUR_|EXAMPLE|CHANGE_ME|xxx|placeholder|<|\$\{|\.\.\.)/i;

// Known public example values from vendor docs, safe to keep in tests.
const ALLOW = [/AKIAIOSFODNN7EXAMPLE/];

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

function isText(base) {
  if (SKIP_FILES.has(base)) return false;
  return TEXT_EXTS.has(path.extname(base)) || base.startsWith('.env') || base === 'Dockerfile';
}

const isRealEnv = (base) => base === '.env' || (/^\.env(\..+)?$/.test(base) && !base.endsWith('.example'));
const isExampleEnv = (base) => base.endsWith('.env.example') || base === '.env.example';

const hits = [];
for (const file of walk(ROOT)) {
  const base = path.basename(file);
  if (isRealEnv(base) || !isText(base)) continue;
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (rel === 'scripts/scan-secrets.js') continue;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (ALLOW.some((re) => re.test(line))) return;
    for (const [what, re] of ISSUED) {
      if (re.test(line)) hits.push(`${rel}:${i + 1}  ${what}`);
    }
    if (isExampleEnv(base)) {
      const m = ASSIGN.exec(line);
      if (m && !PLACEHOLDER.test(m[3])) hits.push(`${rel}:${i + 1}  ${m[1]} has a value in an example env file`);
    }
  });
}

if (hits.length) {
  console.error('Possible secrets found:\n  ' + hits.join('\n  '));
  console.error('\nMove them to an env file that is not committed, and rotate any real key that was pushed.');
  process.exit(1);
}
console.log('scan-secrets: no secrets found');
