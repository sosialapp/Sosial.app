/** "@Sosial " → "sosial": TikTok names compared without @, case or spaces around. */
export function normName(v: unknown): string {
  return typeof v === "string" ? v.trim().replace(/^@+/, "").trim().toLowerCase() : "";
}

/** The regular login's display name is one of the channel's own names. */
export function sameTikTokAccount(loginName: string, channelNames: unknown[]): boolean {
  const n = normName(loginName);
  if (!n) return false;
  return channelNames.map(normName).filter(Boolean).includes(n);
}
