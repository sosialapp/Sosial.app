// content-bank · server actions for the content bank (p183)
//
// Notes, templates and brand profiles are written by the apps directly under
// RLS. What needs the server lives here:
//
// POST { action: "add_link", url, title?, use_for?, pinned?, bank_id?, folder_id?, workspace_id? }
//   → 200 { item }        fetches the page (SSRF-guarded) and saves its text
// POST { action: "import_candidates", limit?, workspace_id? }
//   → 200 { posts: [...] } best published posts not yet in the bank
// POST { action: "import_posts", ids: [post_target_id], bank_id?, folder_id?, workspace_id? }
//   → 200 { items: [...] } saves the picked posts as style examples
// POST { action: "add_media", media_id, notes?, describe?, bank_id?, folder_id?, workspace_id? }
//   → 200 { item, note? }  adds a media-library image or video (no copy) and,
//                          unless describe: false, has the AI describe it
//                          (1 AI credit, refunded on failure)
// POST { action: "describe", item_id, workspace_id? }
//   → 200 { item, note? }  re-describes a media item, keeping the user's notes
// POST { action: "learn", bank_id?, workspace_id?, card?, days? }
//   → 200 { added, duplicates, folder_id, card, note? }
//                          the weekly auto-learn run (p213): ranks this
//                          workspace's sent posts, adds up to N winners to the
//                          bank's "Proven posts" folder, pins the newest five
//                          and rewrites the Style card. `card: false` skips the
//                          one AI call; without an AI key or credits the card
//                          is still written from measured numbers.
//                          Runs for a signed-in member, or for the worker with
//                          the service role key and an explicit workspace_id.
//
// bank_id defaults to the workspace's default bank; the database trigger
// refuses a bank or folder from another workspace (400).
//
//   · 400 bad input · 401 signed out · 403 not a member · 409 plan limit
//     reached · 422 the link couldn't be read · 500 misconfigured
//
// Every query runs with the service role, scoped to a workspace the caller
// was just verified to belong to. The plan cap is the database trigger
// (enforce_content_bank_limit); a 409 carries its message.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { type AiGateContext, callerId, newRequestId } from "../_shared/usage.ts";
import { aiComplete, startAiCall, startAiForWorkspace } from "../_shared/ai.ts";
import { type LearnCandidate, pickLearned, scoreOf } from "../_shared/bankLearn.ts";
import { asUuid, fetchPublicPage, resolveWorkspace } from "../_shared/contentBank.ts";
import { cutAt, mediaBody, notesFromBody, titleFromText } from "../_shared/contentBankText.ts";
import { describeMedia, type MediaAsset } from "../_shared/mediaDescribe.ts";
import { type StyleSample, cardBody, cardPrompt, cardTitle, styleStats } from "../_shared/styleCard.ts";

const MEDIA_COLUMNS = "id,kind,storage_path,thumb_path,storage_backend,mime_type,byte_size,duration_ms,original_filename";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

const USE_FOR = ["facts", "style", "both"] as const;
type UseFor = (typeof USE_FOR)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS =
  "id,bank_id,folder_id,kind,title,body,use_for,pinned,source_url,source_post_target_id,template_ref,media_id,created_at,updated_at";

function rest(key: string, extra: Record<string, string> = {}): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}

/** Insert rows; a plan-cap trigger failure becomes a readable 409. */
async function insertItems(
  supaUrl: string,
  serviceKey: string,
  rows: Record<string, unknown>[],
): Promise<{ ok: true; items: unknown[] } | { ok: false; res: Response }> {
  const r = await fetch(`${supaUrl}/rest/v1/content_bank_items?select=${COLUMNS}`, {
    method: "POST",
    headers: rest(serviceKey, { "Content-Type": "application/json", Prefer: "return=representation" }),
    body: JSON.stringify(rows),
  });
  if (r.ok) return { ok: true, items: (await r.json()) as unknown[] };
  const err = (await r.json().catch(() => null)) as { message?: string; code?: string } | null;
  const msg = err?.message ?? "";
  if (msg.includes("bank_limit")) {
    const n = /includes (\d+)/.exec(msg)?.[1];
    return {
      ok: false,
      res: bad(
        n
          ? `Your plan holds ${n} content bank items. Delete some or upgrade to add more.`
          : "Your content bank is full on this plan.",
        409,
      ),
    };
  }
  if (err?.code === "23505") return { ok: false, res: bad("That's already in your content bank.", 409) };
  if (msg.includes("bank_mismatch")) return { ok: false, res: bad("That bank or folder isn't in this workspace.", 400) };
  return { ok: false, res: bad("Couldn't save to the content bank. Try again.", 500) };
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supaUrl || !anonKey || !serviceKey) return bad("Function misconfigured.", 500);

  const authHeader = req.headers.get("Authorization") ?? "";

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }

  // The weekly learn job runs from the worker with the service role key (or
  // the inbox copilot token) and must name the workspace. A person can never
  // take this path: their JWT is not either of those tokens.
  const bearer = authHeader.replace(/^bearer\s+/i, "").trim();
  const isWorker = bearer !== "" &&
    [serviceKey, Deno.env.get("INBOX_COPILOT_TOKEN") ?? ""].includes(bearer);

  let uid = "";
  let wid = "";
  if (isWorker) {
    wid = asUuid(body["workspace_id"]) ?? "";
    if (!wid) return bad("workspace_id is required for a job.", 400);
  } else {
    if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
    uid = await callerId({ supaUrl, serviceKey, authHeader, anonKey });
    if (!uid) return bad("Sign in first.", 401);
    wid = await resolveWorkspace(supaUrl, serviceKey, uid, body["workspace_id"]);
    if (!wid) return bad("Join or create a workspace first.", 403);
    if (typeof body["workspace_id"] === "string" && body["workspace_id"] && body["workspace_id"] !== wid) {
      return bad("You're not a member of that workspace.", 403);
    }
  }

  const action = typeof body["action"] === "string" ? body["action"] : "";
  // Where new items go. Omitted bank_id → the default bank (trigger).
  const place = {
    ...(asUuid(body["bank_id"]) ? { bank_id: asUuid(body["bank_id"]) } : {}),
    folder_id: asUuid(body["folder_id"]),
  };

  /* ---------------------------------------------------------- add_link */
  if (action === "add_link") {
    const url = typeof body["url"] === "string" ? body["url"].trim() : "";
    if (!url) return bad("Paste a link to save.");
    if (url.length > 2000) return bad("That link is too long.");
    const useFor: UseFor = (USE_FOR as readonly string[]).includes(String(body["use_for"]))
      ? (body["use_for"] as UseFor)
      : "facts";
    const page = await fetchPublicPage(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    if (!page.ok) return bad(page.reason, 422);
    const given = typeof body["title"] === "string" ? body["title"].trim().slice(0, 200) : "";
    const text = [page.description, page.text].filter(Boolean).join("\n\n");
    const saved = await insertItems(supaUrl, serviceKey, [{
      workspace_id: wid,
      ...place,
      created_by: uid,
      kind: "link",
      title: given || page.title || new URL(page.url).hostname,
      body: cutAt(text, 20000),
      use_for: useFor,
      pinned: body["pinned"] === true,
      source_url: page.url,
    }]);
    if (!saved.ok) return saved.res;
    return Response.json({ item: saved.items[0] }, { headers: CORS });
  }

  /* ------------------------------------------------- import_candidates */
  if (action === "import_candidates") {
    const limit = typeof body["limit"] === "number" ? Math.min(50, Math.max(1, Math.floor(body["limit"]))) : 20;
    const r = await fetch(`${supaUrl}/rest/v1/rpc/content_bank_import_candidates`, {
      method: "POST",
      headers: rest(serviceKey, { "Content-Type": "application/json" }),
      body: JSON.stringify({ p_workspace_id: wid, p_limit: limit }),
    });
    if (!r.ok) return bad("Couldn't load your past posts. Try again.", 500);
    return Response.json({ posts: await r.json() }, { headers: CORS });
  }

  /* ------------------------------------------------------ import_posts */
  if (action === "import_posts") {
    const ids = (Array.isArray(body["ids"]) ? body["ids"] : [])
      .filter((x): x is string => typeof x === "string" && UUID.test(x))
      .slice(0, 50);
    if (!ids.length) return bad("Pick at least one post to import.");
    // Re-read the candidates server-side: only posts from this workspace, and
    // the caption text comes from the database, never from the request.
    const r = await fetch(`${supaUrl}/rest/v1/rpc/content_bank_import_candidates`, {
      method: "POST",
      headers: rest(serviceKey, { "Content-Type": "application/json" }),
      body: JSON.stringify({ p_workspace_id: wid, p_limit: 50 }),
    });
    if (!r.ok) return bad("Couldn't load your past posts. Try again.", 500);
    const all = (await r.json()) as { post_target_id: string; provider: string; caption: string; remote_url: string | null }[];
    const picked = all.filter((p) => ids.includes(p.post_target_id));
    if (!picked.length) return bad("Those posts are already in your bank or can't be imported.", 409);
    const saved = await insertItems(
      supaUrl,
      serviceKey,
      picked.map((p) => ({
        workspace_id: wid,
        ...place,
        created_by: uid,
        kind: "post",
        title: titleFromText(p.caption),
        body: cutAt(p.caption, 20000),
        use_for: "style",
        pinned: false,
        source_url: p.remote_url,
        source_post_target_id: p.post_target_id,
      })),
    );
    if (!saved.ok) return saved.res;
    return Response.json({ items: saved.items }, { headers: CORS });
  }

  /* --------------------------------------------- add_media / describe */
  if (action === "add_media" || action === "describe") {
    const ctx: AiGateContext = { supaUrl, serviceKey, authHeader, anonKey };
    const getRow = async <T>(path: string): Promise<T | null> => {
      const r = await fetch(`${supaUrl}/rest/v1/${path}`, { headers: rest(serviceKey) });
      if (!r.ok) return null;
      return ((await r.json()) as T[])[0] ?? null;
    };
    const patchItem = async (id: string, patch: Record<string, unknown>) => {
      const r = await fetch(`${supaUrl}/rest/v1/content_bank_items?id=eq.${id}&workspace_id=eq.${wid}&select=${COLUMNS}`, {
        method: "PATCH",
        headers: rest(serviceKey, { "Content-Type": "application/json", Prefer: "return=representation" }),
        body: JSON.stringify(patch),
      });
      return r.ok ? ((await r.json()) as unknown[])[0] ?? null : null;
    };

    let item: { id: string; body: string; media_id: string | null } | null;
    let asset: MediaAsset | null;
    if (action === "add_media") {
      const mediaId = asUuid(body["media_id"]);
      if (!mediaId) return bad("Pick a file to add.");
      asset = await getRow<MediaAsset>(
        `media_assets?id=eq.${mediaId}&workspace_id=eq.${wid}&status=eq.ready&select=${MEDIA_COLUMNS}`,
      );
      if (!asset) return bad("That file isn't in this workspace's media, or hasn't finished uploading.", 404);
      const notes = typeof body["notes"] === "string" ? body["notes"].slice(0, 4000) : "";
      const saved = await insertItems(supaUrl, serviceKey, [{
        workspace_id: wid,
        ...place,
        created_by: uid,
        kind: "media",
        media_id: asset.id,
        title: (asset.original_filename || (asset.kind === "video" ? "Video" : "Image")).slice(0, 200),
        body: mediaBody("", notes),
        use_for: "facts",
      }]);
      if (!saved.ok) return saved.res;
      item = saved.items[0] as typeof item;
      if (body["describe"] === false) return Response.json({ item }, { headers: CORS });
    } else {
      const itemId = asUuid(body["item_id"]);
      if (!itemId) return bad("Pick an item to describe.");
      item = await getRow(`content_bank_items?id=eq.${itemId}&workspace_id=eq.${wid}&kind=eq.media&select=${COLUMNS}`);
      if (!item?.media_id) return bad("That item isn't an image or video.", 404);
      asset = await getRow<MediaAsset>(`media_assets?id=eq.${item.media_id}&workspace_id=eq.${wid}&select=${MEDIA_COLUMNS}`);
      if (!asset) return bad("That file is no longer in your media.", 404);
    }

    // Describe: charged up front, refunded if the AI fails. Adding the file
    // never fails because of this step; the item is returned either way.
    // The workspace's own AI key when it has one (p202, no credits).
    const requestId = newRequestId();
    const ai = await startAiCall(ctx, "describe", requestId, wid);
    if (!ai.ok) {
      return Response.json({ item, note: `${ai.message} Saved without a description.` }, { headers: CORS });
    }
    try {
      const d = await describeMedia({ supaUrl, anonKey, authHeader, target: ai.target, asset });
      if (!d.text) await ai.refund();
      const updated = d.text ? await patchItem(item!.id, { body: mediaBody(d.text, notesFromBody(item!.body)) }) : null;
      return Response.json({ item: updated ?? item, ...(d.note ? { note: d.note } : {}) }, { headers: CORS });
    } catch (e) {
      await ai.refund();
      const why = e instanceof Error ? e.message : "The AI couldn't describe it.";
      return Response.json({ item, note: `${why} Saved without a description; try "Describe again" later.` }, { headers: CORS });
    }
  }

  /* --------------------------------------------------------------- learn */
  if (action === "learn") {
    const bankId = asUuid(body["bank_id"]);
    const days = typeof body["days"] === "number" ? Math.min(3650, Math.max(7, Math.floor(body["days"]))) : 120;
    const wantCard = body["card"] !== false;

    const rpc = async <T>(fn: string, args: unknown): Promise<T | null> => {
      const r = await fetch(`${supaUrl}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: rest(serviceKey, { "Content-Type": "application/json" }),
        body: JSON.stringify(args),
      });
      return r.ok ? ((await r.json()) as T) : null;
    };
    const getRows = async <T>(path: string): Promise<T[]> => {
      const r = await fetch(`${supaUrl}/rest/v1/${path}`, { headers: rest(serviceKey) });
      return r.ok ? ((await r.json()) as T[]) : [];
    };

    type Plan = {
      error?: string;
      bank_id: string;
      folder_id: string;
      cap: number;
      headroom: number;
      plan: string;
      card_id: string | null;
      candidates: LearnCandidate[];
    };
    const planOf = (d: number) =>
      rpc<Plan>("content_bank_learn_plan", { p_workspace_id: wid, p_bank_id: bankId, p_days: d });

    let plan = await planOf(days);
    if (!plan) return bad("Couldn't read your posts. Try again.", 500);
    if (plan.error === "no_bank") return bad("Create a content bank first.", 404);
    // Too few posts in the window to make a sample: look further back once.
    if (!plan.candidates?.length && days < 3650) plan = (await planOf(3650)) ?? plan;

    const bank = plan.bank_id;
    const folderFilter = `bank_id=eq.${bank}&folder_id=eq.${plan.folder_id}&learned_at=not.is.null`;
    const existing = (await getRows<{ body: string }>(
      `content_bank_items?${folderFilter}&select=body&limit=40`,
    )).map((r) => r.body);

    // One slot is held for a Style card when the bank has none yet: the card
    // is what actually teaches the voice, so it outranks the Nth post.
    const room = Math.max(0, Math.min(plan.cap, plan.headroom - (plan.card_id ? 0 : 1)));
    const { picks, duplicates } = pickLearned(plan.candidates ?? [], { cap: room, existing });

    let added = 0;
    if (picks.length) {
      const saved = await insertItems(
        supaUrl,
        serviceKey,
        picks.map((p) => ({
          workspace_id: wid,
          bank_id: bank,
          folder_id: plan!.folder_id,
          created_by: uid || null,
          kind: "post",
          title: titleFromText(p.caption),
          body: cutAt(p.caption, 20000),
          use_for: "style",
          // finalize() decides which five are pinned, so a re-run is stable.
          pinned: false,
          source_url: p.remote_url,
          source_post_target_id: p.post_target_id,
          provider: p.provider,
          has_media: p.has_media,
          learned_at: new Date().toISOString(),
          performance: {
            likes: p.likes,
            comments: p.comments,
            shares: p.shares,
            views: p.views,
            score: Math.round(scoreOf(p) * 100) / 100,
            provider: p.provider,
            at: p.sent_at,
          },
        })),
      );
      if (!saved.ok) return saved.res;
      added = saved.items.length;
    }

    const fin = await rpc<{ folder_id: string; learned: number; pinned: number; pruned: number }>(
      "content_bank_learn_finalize",
      { p_workspace_id: wid, p_bank_id: bank },
    );

    /* The card: measured numbers always, model rules when there is AI. A
       failed model call must never cost the user the run, so the card is
       written either way and the credit is refunded. A run that added nothing
       to an existing card keeps it as-is — no point spending a credit to
       re-distil the same five posts. */
    let card: { id: string; title: string } | null = plan.card_id
      ? { id: plan.card_id, title: "" }
      : null;
    const needCard = wantCard && (added > 0 || !plan.card_id);
    if (needCard) {
      const samples = await getRows<{
        id: string;
        body: string;
        provider: string | null;
        has_media: boolean;
        performance: Record<string, unknown> | null;
      }>(`content_bank_items?${folderFilter}&select=id,body,provider,has_media,performance&order=learned_at.desc&limit=5`);

      if (samples.length) {
        const list: StyleSample[] = samples.map((s) => ({
          body: s.body,
          provider: s.provider,
          hasMedia: s.has_media,
          performance: s.performance as StyleSample["performance"],
        }));
        const stats = styleStats(list);
        let rules = "";
        const ai = await startAiForWorkspace(supaUrl, serviceKey, wid, "style", newRequestId());
        if (ai.ok) {
          try {
            const { system, user } = cardPrompt(list, stats);
            rules = await aiComplete(ai.target, {
              system,
              user,
              maxTokens: 400,
              temperature: 0.4,
              timeoutMs: 45_000,
            });
          } catch {
            await ai.refund();
          }
        }
        const patch = { title: cardTitle(new Date()), body: cardBody(stats, rules), use_for: "style", pinned: true };
        let saved: { id: string; title: string } | null = null;
        if (plan.card_id) {
          const r = await fetch(
            `${supaUrl}/rest/v1/content_bank_items?id=eq.${plan.card_id}&workspace_id=eq.${wid}&select=id,title`,
            {
              method: "PATCH",
              headers: rest(serviceKey, { "Content-Type": "application/json", Prefer: "return=representation" }),
              body: JSON.stringify(patch),
            },
          );
          saved = r.ok ? ((await r.json()) as { id: string; title: string }[])[0] ?? null : null;
        }
        if (!saved) {
          const ins = await insertItems(supaUrl, serviceKey, [{
            workspace_id: wid,
            bank_id: bank,
            created_by: uid || null,
            kind: "note",
            ...patch,
          }]);
          if (ins.ok) saved = ins.items[0] as { id: string; title: string };
        }
        if (saved) {
          card = saved;
          await fetch(`${supaUrl}/rest/v1/content_banks?id=eq.${bank}`, {
            method: "PATCH",
            headers: rest(serviceKey, { "Content-Type": "application/json" }),
            body: JSON.stringify({ autolearn_card_id: saved.id }),
          });
        }
      }
    }

    return Response.json(
      {
        added,
        duplicates,
        folder_id: plan.folder_id,
        learned: fin?.learned ?? null,
        pinned: fin?.pinned ?? null,
        pruned: fin?.pruned ?? 0,
        card,
        note: added
          ? undefined
          : plan.cap === 0
            ? "This week's examples are already learned. The next run is Monday."
            : duplicates
              ? "Your best posts are already in the bank."
              : "No posts in this window to learn from yet.",
      },
      { headers: CORS },
    );
  }

  return bad("Unknown action.");
});
