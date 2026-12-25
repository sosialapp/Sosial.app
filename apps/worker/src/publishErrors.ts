/**
 * What kind of publish failure is this?
 *
 *   rate       the platform throttled us (Meta "(#4) Application request
 *              limit reached", 429...). Retrying soon only spends more of the
 *              same window: wait it out without burning an attempt.
 *   transient  the network or the platform hiccuped (Node's "fetch failed",
 *              resets, timeouts, 5xx). Retry with the queue's backoff.
 *   permanent  anything else (media too big, revoked access, policy...).
 *              Fails the target now with the message.
 *
 * Before this, every error marked the target failed straight away, which also
 * switched off complete_job's retries, so one blip was a failed post.
 * Pure and unit-tested; unknown errors stay permanent (never retry blindly).
 */
export type PublishErrorKind = 'rate' | 'transient' | 'permanent';

const RATE = [
  /application request limit/i,
  /request limit reached/i,
  /\(#(4|17|32|613)\)/,
  /\b(error )?code[ :"]*(4|17|32|613|80001|80002|80004|80005|80006|80008)\b/i,
  /rate[ -]?limit/i,
  /too many requests/i,
  /\b429\b/,
  /reduce the amount of data/i,
  /calls? to this api have exceeded/i,
];

const TRANSIENT = [
  /fetch failed/i,
  /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]+)\b/,
  /socket hang up/i,
  /network (error|request failed)/i,
  /timed? ?out/i,
  /\babort(ed)?\b/i,
  /\((5\d\d)\)/,
  /\b(HTTP|status) ?5\d\d\b/i,
  /\b(502|503|504)\b/,
  /bad gateway|service unavailable|gateway time/i,
  /temporar(y|ily) (unavailable|error|issue)/i,
  /an unexpected error has occurred.*retry/i,
  /please retry|try again later|retry shortly/i,
  // The network is still preparing our upload; nothing has been posted yet.
  /still processing/i,
  /is_transient["']?\s*:\s*true/i,
];

/** Message wording that is never worth retrying, even if it also says "timeout" etc. */
const PERMANENT = [
  /\bover \d+ ?(MB|GB)\b/i,
  /not supported|unsupported/i,
  /expired|revoked|re-?connect|reauth|invalid (oauth|access) token|session has been invalidated/i,
  /permission|not authori[sz]ed|forbidden|\b(401|403)\b/i,
  /could not process the video/i,
  // TikTok already has the post; a second try could publish it twice.
  /may still land/i,
];

export function publishErrorKind(message: unknown): PublishErrorKind {
  const m = String(message ?? '');
  if (RATE.some((r) => r.test(m))) return 'rate';
  if (PERMANENT.some((r) => r.test(m))) return 'permanent';
  if (TRANSIENT.some((r) => r.test(m))) return 'transient';
  return 'permanent';
}

/** Meta's app-wide limit (shared by every channel of every customer). */
export function isMetaAppLimit(message: unknown): boolean {
  const m = String(message ?? '');
  return /application request limit|\(#4\)|\bcode[ :"]*4\b/i.test(m);
}

export const META_PROVIDERS = new Set(['facebook', 'instagram', 'threads']);

/** Rate-limited publishes wait this long, then try again (no attempt used). */
export const RATE_WAIT_MS = 20 * 60_000;
/** ...for at most this long after the first try, then fail normally. */
export const RATE_GIVE_UP_MS = 6 * 60 * 60_000;
