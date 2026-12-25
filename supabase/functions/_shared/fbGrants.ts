// What a Facebook login really shared with Sosial.
//
// /me/accounts leaves out Pages held by a Business Portfolio, so someone who
// ticked their Page in Facebook's dialog could still get an empty list. The
// token itself names every Page they ticked (debug_token granular_scopes), and
// each of those can be read by its id.

export interface FbGrants {
  /** Pages the person ticked in Facebook's dialog. */
  page_ids: string[];
  /** False when they turned off "show a list of the Pages you manage". */
  sees_pages: boolean;
}

/** Read the grants out of a debug_token answer. Null when it isn't a valid
 *  token of this app. */
export function readFbGrants(answer: unknown, appId: string): FbGrants | null {
  const d = (answer as { data?: Record<string, unknown> } | null)?.data;
  if (!d || d.is_valid !== true || String(d.app_id ?? "") !== appId) return null;
  const scopes = Array.isArray(d.scopes) ? d.scopes.map(String) : [];
  const ids = new Set<string>();
  for (const g of Array.isArray(d.granular_scopes) ? d.granular_scopes : []) {
    // Other scopes (instagram_…, business_…) name accounts that aren't Pages.
    if (!String(g?.scope ?? "").startsWith("pages_") || !Array.isArray(g.target_ids)) continue;
    for (const t of g.target_ids) if (/^\d+$/.test(String(t))) ids.add(String(t));
  }
  return { page_ids: [...ids].slice(0, 50), sees_pages: scopes.includes("pages_show_list") };
}

export async function fbGrants(graph: string, appId: string, secret: string, userToken: string): Promise<FbGrants | null> {
  const q = new URLSearchParams({ input_token: userToken, access_token: `${appId}|${secret}` });
  const r = await fetch(`${graph}/debug_token?${q}`);
  return readFbGrants(await r.json().catch(() => null), appId);
}
