// Why YouTube gave no channel after a good Google sign-in, in words the person
// can act on. Every reason used to read "Google hid the channel, try again.",
// even on days when Sosial's YouTube allowance was empty and trying again could
// not work.

export const NO_YOUTUBE_CHANNEL =
  "This Google account has no YouTube channel. Create one on YouTube, or sign in with the account that owns your channel.";

/** Whole hours until midnight Pacific, when YouTube starts a new day (at least 1). */
export function hoursToReset(now = Date.now()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Math.max(1, Math.ceil((24 * 60 - part("hour") * 60 - part("minute")) / 60));
}

type GoogleError = { message?: unknown; errors?: { reason?: unknown }[] };

export function youtubeRefusal(body: Record<string, unknown>, status: number, now = Date.now()): string {
  const e = (body.error ?? {}) as GoogleError;
  const message = typeof e.message === "string" ? e.message.replace(/<[^>]*>/g, "").trim() : "";
  const reasons = Array.isArray(e.errors) ? e.errors.map((x) => String(x?.reason ?? "")) : [];
  if (reasons.includes("quotaExceeded") || reasons.includes("dailyLimitExceeded") || /exceeded your .*quota/i.test(message)) {
    const h = hoursToReset(now);
    return `YouTube's daily limit is used up, so no channel can connect right now. Your account is fine. Try again in about ${h} ${h === 1 ? "hour" : "hours"}.`;
  }
  if (/insufficient authentication scopes/i.test(message) || reasons.includes("insufficientPermissions")) {
    return "YouTube access was not allowed. Connect again and tick every YouTube box on the Google page.";
  }
  if (reasons.includes("youtubeSignupRequired")) return NO_YOUTUBE_CHANNEL;
  return `YouTube could not read your channel: ${message.slice(0, 140) || `error ${status}`}`;
}
