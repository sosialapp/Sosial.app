/**
 * Cross-page handoff into the composer (CreateHub). Tab switches and the
 * first-post step are client navigations that mount a fresh composer, so
 * flows that hand it content (template use, studio export, idea posting,
 * /start/post) stash it here. Consumed once on the composer's next mount.
 * Kept in its own small module so a page can hand off without loading the
 * whole composer.
 */
export interface HubHandoff {
  prefill?: { title: string; body: string; key: number; thread?: boolean; parts?: string[] };
  files?: File[] | null;
}

let hubHandoff: HubHandoff | null = null;

export function setHubHandoff(h: HubHandoff): void {
  hubHandoff = h;
}

export function takeHubHandoff(): HubHandoff | null {
  const h = hubHandoff;
  hubHandoff = null;
  return h;
}
