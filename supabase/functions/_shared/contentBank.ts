// _shared/contentBank.ts · server side of the content bank (p183).
//
//   resolveWorkspace  which workspace a request is about (checked membership)
//   loadBankForPrompt brand + pinned + best matches → prompt blocks + "used"
//   fetchPublicPage   a saved link's page text, with SSRF protection
//
// Everything talks to PostgREST with the service role, so every query
// filters by a workspace the caller was verified to belong to.

import {
  type BankRow, type BankUsed, bankPromptBlocks, checkPublicUrl, htmlToText,
  isPrivateIPv4, isPrivateIPv6,
} from "./contentBankText.ts";

export type { BankUsed };

function rest(key: string, extra: Record<string, string> = {}): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A request value as a uuid, or null. */
export function asUuid(v: unknown): string | null {
  return typeof v === "string" && UUID.test(v) ? v : null;
}

/**
 * The workspace to use for `uid`: the requested one if they are an active
 * member, else their account's active workspace (profiles.active_workspace_id,
 * shared by web and phone), else their first active membership. "" = none.
 */
export async function resolveWorkspace(
  supaUrl: string,
  serviceKey: string,
  uid: string,
  requested?: unknown,
): Promise<string> {
  try {
    const r = await fetch(
      `${supaUrl}/rest/v1/workspace_members?user_id=eq.${uid}&status=eq.active&select=workspace_id`,
      { headers: rest(serviceKey) },
    );
    if (!r.ok) return "";
    const ids = ((await r.json()) as { workspace_id: string }[]).map((m) => m.workspace_id);
    if (!ids.length) return "";
    if (typeof requested === "string" && UUID.test(requested) && ids.includes(requested)) return requested;
    const p = await fetch(
      `${supaUrl}/rest/v1/profiles?id=eq.${uid}&select=active_workspace_id`,
      { headers: rest(serviceKey) },
    );
    if (p.ok) {
      const active = ((await p.json()) as { active_workspace_id?: string | null }[])[0]?.active_workspace_id;
      if (active && ids.includes(active)) return active;
    }
    return ids[0];
  } catch {
    return "";
  }
}

/**
 * Bank reference text for a generation. Never throws: a bank problem must not
 * break writing, it just writes without the bank.
 */
export async function loadBankForPrompt(
  supaUrl: string,
  serviceKey: string,
  workspaceId: string,
  query: string,
  bankId?: unknown,
  limit = 5,
): Promise<{ facts: string; style: string; used: BankUsed[] }> {
  const none = { facts: "", style: "", used: [] as BankUsed[] };
  if (!workspaceId || !serviceKey) return none;
  try {
    const r = await fetch(`${supaUrl}/rest/v1/rpc/content_bank_search`, {
      method: "POST",
      headers: rest(serviceKey, { "Content-Type": "application/json" }),
      // An unknown or foreign bank id finds nothing (the search checks the
      // bank belongs to this workspace); null means the default bank.
      body: JSON.stringify({
        p_workspace_id: workspaceId,
        p_query: query.slice(0, 500),
        p_limit: limit,
        p_bank_id: asUuid(bankId),
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return none;
    const rows = (await r.json()) as BankRow[];
    return Array.isArray(rows) && rows.length ? bankPromptBlocks(rows) : none;
  } catch {
    return none;
  }
}

/** Reject hosts whose DNS answers point into private address space (blocks
 *  public names that resolve to the server's own network). When the runtime
 *  has no DNS API the static checks in checkPublicUrl still apply. */
async function resolvesPrivate(host: string): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  const dns = (globalThis as any).Deno?.resolveDns as
    | ((h: string, t: "A" | "AAAA") => Promise<string[]>)
    | undefined;
  if (!dns) return false;
  const [a, aaaa] = await Promise.all([
    dns(host, "A").catch(() => [] as string[]),
    dns(host, "AAAA").catch(() => [] as string[]),
  ]);
  return a.some(isPrivateIPv4) || aaaa.some(isPrivateIPv6);
}

const MAX_BYTES = 1_500_000;

/**
 * Fetch a public web page and return its readable text. Follows at most 3
 * redirects, re-checking every hop, accepts only HTML or plain text, and
 * stops reading after 1.5 MB.
 */
export async function fetchPublicPage(
  raw: string,
): Promise<{ ok: true; url: string; title: string; description: string; text: string } | { ok: false; reason: string }> {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const check = checkPublicUrl(current);
    if (!check.ok) return check;
    if (await resolvesPrivate(check.url.hostname)) return { ok: false, reason: "That address can't be fetched." };
    let res: Response;
    try {
      res = await fetch(check.url.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; SosialContentBank/1.0)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9",
        },
      });
    } catch {
      return { ok: false, reason: "The page didn't respond. Check the link and try again." };
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel();
      if (!loc) return { ok: false, reason: "The page redirected without saying where." };
      current = new URL(loc, check.url).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, reason: `The page answered with an error (${res.status}).` };
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (type && !type.includes("html") && !type.includes("text/plain")) {
      await res.body?.cancel();
      return { ok: false, reason: "That link isn't a web page. Files can be added in a later update." };
    }
    const body = await readCapped(res, MAX_BYTES);
    const page = type.includes("text/plain")
      ? { title: "", description: "", text: body.slice(0, 20000).trim() }
      : htmlToText(body);
    if (!page.text && !page.description) return { ok: false, reason: "No readable text was found on that page." };
    return { ok: true, url: check.url.toString(), ...page };
  }
  return { ok: false, reason: "The page redirected too many times." };
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, max));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, all.length - off);
    all.set(c.subarray(0, take), off);
    off += take;
    if (off >= all.length) break;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}
