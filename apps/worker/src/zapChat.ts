/** Days for posts asked for in the Zap chat (p306): from the asked day, or
 *  tomorrow in the workspace's timezone, one a day. Never in the past. */
export function chatPostDays(start: string | null, tz: string, count: number, now = new Date()): string[] {
  let today: string;
  try {
    today = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    today = now.toISOString().slice(0, 10);
  }
  const add = (iso: string, n: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const tomorrow = add(today, 1);
  const first = start && /^\d{4}-\d{2}-\d{2}$/.test(start) && start >= tomorrow ? start : tomorrow;
  return Array.from({ length: Math.min(3, Math.max(1, count)) }, (_, i) => add(first, i));
}
