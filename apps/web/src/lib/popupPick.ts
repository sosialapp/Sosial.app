/** The popup to show: newest first, never one the user already saw (pure, tested). */
export function pickPopup<T extends { id: string }>(
  newestFirst: T[],
  seenInDb: Iterable<string>,
  seenHere: Iterable<string>,
): T | null {
  const seen = new Set<string>([...seenInDb, ...seenHere]);
  return newestFirst.find((r) => !seen.has(r.id)) ?? null;
}
