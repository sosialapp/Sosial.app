// Does Meta still honour an Instagram login? Read from the answer to
// GET graph.instagram.com/me. true: yes. false: dead (password changed, app
// removed, expired). null: no verdict (outage, rate limit), treat as before.
// Same dead codes as the worker's health check (apps/worker/src/refresh.ts).
const DEAD = new Set([102, 190, 463, 467]);

export function instagramVerdict(status: number, body: unknown): boolean | null {
  const j = (body && typeof body === "object" ? body : {}) as { id?: unknown; error?: { code?: unknown } };
  if (status >= 200 && status < 300 && j.id) return true;
  if (status === 401 || DEAD.has(Number(j.error?.code))) return false;
  return null;
}
