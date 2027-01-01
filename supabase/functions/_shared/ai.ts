// _shared/ai.ts · one way for every user-facing AI function to call a model.
//
// Bring your own key (p202), self-hosted only (AI_BYO_ENABLED=1; hosted
// Sosial leaves it off): a workspace can set its own provider and key in
// Team settings. When it has one, calls go to that provider with that key and
// no Sosial AI credits are charged. Without one, calls go to the server's
// OPENAI_API_KEY and draw from the credit ledger (usage.ts), as before. A
// self-hosted server with no OPENAI_API_KEY simply asks people to add a key.
//
// Providers:
//   openai      api.openai.com (Chat Completions; Responses API for web search)
//   anthropic   api.anthropic.com Messages API
//   gemini      Google's OpenAI-compatible endpoint
//   openrouter  openrouter.ai (OpenAI-compatible, hundreds of models)
//   compatible  any OpenAI-compatible base URL (Ollama, LM Studio, vLLM...).
//               Only when the server sets AI_ALLOW_CUSTOM_BASE_URL=1, because
//               the function would otherwise fetch a URL the user typed.
//
// Raw fetch, no SDKs: edge functions in this repo stay dependency-free so a
// registry outage can't break a deploy, and five providers share one shape.
// KEEP the provider list and default models in lockstep with
// apps/web/src/lib/ai/providers.ts.

import { chatSettings, type Effort, OPENAI_MODEL } from "./openaiModel.ts";
import { type AiGateContext, callerId, gateAiCredits, refundAiCredits } from "./usage.ts";
import { type AiAction, costOf } from "./aiCredits.ts";
import { resolveWorkspace } from "./contentBank.ts";

export type AiProviderId = "openai" | "anthropic" | "gemini" | "openrouter" | "compatible";

export const PROVIDER_LABELS: Record<AiProviderId, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openrouter: "OpenRouter",
  compatible: "your AI server",
};

const CHAT_URLS: Record<Exclude<AiProviderId, "anthropic" | "compatible">, string> = {
  openai: "https://api.openai.com/v1/chat/completions",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
};

export interface AiTarget {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  /** compatible only: the server's OpenAI-style base, e.g. http://ollama:11434/v1 */
  baseUrl?: string;
  /** true = the workspace's own key (no credits charged) */
  byo: boolean;
}

export interface AiRequest {
  system?: string;
  user: string;
  /** image URLs the model should look at (vision) */
  images?: string[];
  /** ask for one JSON object; the returned text is that object, fences stripped */
  json?: boolean;
  temperature?: number;
  maxTokens: number;
  /** "low" when someone is waiting on screen (OpenAI thinking models; ignored elsewhere) */
  effort?: Effort;
  /** live web search where the provider has it (OpenAI, Anthropic); ignored elsewhere */
  search?: boolean;
  timeoutMs?: number;
}

export class AiError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

/**
 * BYO AI is a self-hosted feature (AI_BYO_ENABLED=1). Hosted Sosial leaves it
 * off, so a stray workspace_ai_providers row is never read there and every
 * call runs on the server key and credits. Mirrors apps/web byoAiEnabled().
 */
export function byoAiEnabled(): boolean {
  return Deno.env.get("AI_BYO_ENABLED") === "1";
}

export function customBaseUrlAllowed(): boolean {
  return Deno.env.get("AI_ALLOW_CUSTOM_BASE_URL") === "1";
}

/** A clean http(s) base URL without a trailing slash, or "" when it isn't one. */
export function cleanBaseUrl(raw: string | null | undefined): string {
  try {
    const u = new URL(String(raw ?? "").trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (u.username || u.password) return "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function rest(key: string): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

/** The workspace's own provider, or null when it has none (or it can't be used here). */
export async function loadWorkspaceAi(
  supaUrl: string,
  serviceKey: string,
  workspaceId: string,
): Promise<AiTarget | null> {
  if (!byoAiEnabled() || !supaUrl || !serviceKey || !workspaceId) return null;
  let row: { provider?: string; model?: string; base_url?: string | null; api_key?: string | null } | undefined;
  try {
    const r = await fetch(`${supaUrl}/rest/v1/rpc/ai_provider_for_workspace`, {
      method: "POST",
      headers: rest(serviceKey),
      body: JSON.stringify({ p_workspace_id: workspaceId }),
    });
    if (!r.ok) return null;
    row = ((await r.json()) as typeof row[])?.[0];
  } catch {
    return null;
  }
  if (!row?.provider || !row.model) return null;
  const provider = row.provider as AiProviderId;
  if (!(provider in PROVIDER_LABELS)) return null;
  const apiKey = row.api_key ?? "";
  if (provider === "compatible") {
    const baseUrl = cleanBaseUrl(row.base_url);
    if (!baseUrl || !customBaseUrlAllowed()) return null;
    return { provider, model: row.model, apiKey, baseUrl, byo: true };
  }
  if (!apiKey) return null;
  return { provider, model: row.model, apiKey, byo: true };
}

/** The server's own key, the pre-p202 behaviour. */
export function platformAi(): AiTarget | null {
  const apiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  return apiKey ? { provider: "openai", model: OPENAI_MODEL, apiKey, byo: false } : null;
}

function notConfigured(): string {
  return byoAiEnabled()
    ? "AI isn't set up yet. An owner or admin can add your own AI key in Team settings."
    : "AI isn't set up on this server yet. The operator sets OPENAI_API_KEY.";
}

export type AiStart =
  | { ok: false; message: string; status: number }
  | {
    ok: true;
    target: AiTarget;
    userId: string;
    workspaceId: string;
    /** Free plan (p324): write one version for every channel, do not adapt it per channel. */
    oneVersion?: boolean;
    /** give the credits back; a no-op for the workspace's own key */
    refund: () => Promise<void>;
  };

export const FREE_THREAD_MESSAGE =
  "AI threads are on paid plans. Upgrade to write them, or ask for a single post.";
export const FREE_ADAPT_MESSAGE =
  "Adapting a post to each channel is on paid plans. Upgrade, or pick one channel at a time.";

/** Do the tighter free plan rules (p324) cover this workspace? Unsure = no. */
async function freeRulesApply(supaUrl: string, serviceKey: string, workspaceId: string): Promise<boolean> {
  if (!workspaceId) return false;
  try {
    const res = await fetch(`${supaUrl}/rest/v1/rpc/free_rules_apply`, {
      method: "POST",
      headers: rest(serviceKey),
      body: JSON.stringify({ p_workspace_id: workspaceId }),
    });
    return res.ok && (await res.json()) === true;
  } catch {
    return false;
  }
}

/**
 * Pick the model for this call and charge for it when it's on Sosial's key.
 * Order: the workspace's own key (free), then the server key (credits), then
 * a clear "add a key" message. `requestedWorkspace` is the body's
 * workspace_id; it is only honoured when the caller is a member.
 */
export async function startAiCall(
  ctx: AiGateContext,
  action: AiAction,
  requestId: string,
  requestedWorkspace?: unknown,
  /** The caller can write one version for all channels when adapting is not on the plan. */
  canWriteOneVersion = false,
): Promise<AiStart> {
  const noop = async () => {};

  if (ctx.serviceKey) {
    const uid = await callerId(ctx);
    if (!uid) return { ok: false, message: "Sign in first.", status: 401 };
    const wid = await resolveWorkspace(ctx.supaUrl, ctx.serviceKey, uid, requestedWorkspace);

    // Threads and per-channel adapting are paid tools. Checked before anything is charged.
    let oneVersion = false;
    if ((action === "thread" || action === "adapt") && (await freeRulesApply(ctx.supaUrl, ctx.serviceKey, wid))) {
      if (action === "thread") return { ok: false, message: FREE_THREAD_MESSAGE, status: 402 };
      if (!canWriteOneVersion) return { ok: false, message: FREE_ADAPT_MESSAGE, status: 402 };
      oneVersion = true;
    }

    const own = await loadWorkspaceAi(ctx.supaUrl, ctx.serviceKey, wid);
    if (own) return { ok: true, target: own, userId: uid, workspaceId: wid, oneVersion, refund: noop };

    const platform = platformAi();
    if (!platform) return { ok: false, message: notConfigured(), status: 402 };
    const gate = await gateAiCredits(ctx, action, requestId);
    if (!gate.ok) return { ok: false, message: gate.message ?? "Out of credits for this month.", status: gate.status ?? 402 };
    return {
      ok: true,
      target: platform,
      userId: uid,
      workspaceId: wid,
      oneVersion,
      refund: () => refundAiCredits(ctx, requestId),
    };
  }

  // No service key (local dev): no ledger and no per-workspace keys.
  const platform = platformAi();
  if (!platform) return { ok: false, message: notConfigured(), status: 402 };
  return { ok: true, target: platform, userId: "", workspaceId: "", refund: noop };
}

/**
 * startAiCall for work no person started (the inbox copilot, run by the
 * worker): same order, but the credit is charged to the workspace with no
 * user attached. Idempotent by requestId, like every other charge.
 */
export async function startAiForWorkspace(
  supaUrl: string,
  serviceKey: string,
  workspaceId: string,
  action: AiAction,
  requestId: string,
): Promise<AiStart> {
  const noop = async () => {};
  const own = await loadWorkspaceAi(supaUrl, serviceKey, workspaceId);
  if (own) return { ok: true, target: own, userId: "", workspaceId, refund: noop };

  const platform = platformAi();
  if (!platform) return { ok: false, message: notConfigured(), status: 402 };
  type Charge = { ok?: boolean; message?: string; status?: number };
  let payload: Charge | null;
  try {
    const res = await fetch(`${supaUrl}/rest/v1/rpc/ai_consume_credits`, {
      method: "POST",
      headers: rest(serviceKey),
      body: JSON.stringify({
        p_workspace_id: workspaceId,
        p_user_id: null,
        p_action: action,
        p_credits: costOf(action),
        p_request_id: requestId,
        p_model: platform.model,
      }),
    });
    payload = (await res.json().catch(() => null)) as Charge | null;
  } catch {
    // Fail closed: never give away paid AI because the ledger was unreachable.
    return { ok: false, message: "Could not check your credits. Try again.", status: 503 };
  }
  if (!payload || payload.ok !== true) {
    return { ok: false, message: payload?.message ?? "Out of credits for this month.", status: payload?.status ?? 402 };
  }
  return {
    ok: true,
    target: platform,
    userId: "",
    workspaceId,
    refund: () => refundAiCredits({ supaUrl, serviceKey, authHeader: "", anonKey: "" }, requestId),
  };
}

/* ------------------------------------------------------------ errors --- */

function keyHelp(t: AiTarget): string {
  return t.byo ? "Update it in Team settings." : "An owner must update OPENAI_API_KEY.";
}

function providerError(t: AiTarget, status: number, body: unknown): AiError {
  const j = body as { error?: { message?: string; type?: string } | string; message?: string } | null;
  const raw = typeof j?.error === "string" ? j.error : String(j?.error?.message ?? j?.message ?? "");
  const name = PROVIDER_LABELS[t.provider];
  if (status === 401 || status === 403 || /incorrect api key|invalid.*(api )?key|unauthori[sz]ed|permission/i.test(raw)) {
    return new AiError(`${name} rejected the AI key. ${keyHelp(t)}`, 502);
  }
  if (/insufficient_quota|exceeded.*quota|billing|credit balance|payment/i.test(raw)) {
    return new AiError(
      t.byo ? `Your ${name} account is out of credit or quota. Top it up, then try again.` : "AI is temporarily unavailable.",
      502,
    );
  }
  if (status === 404 || /model.*(not found|does not exist|unknown)|no endpoints found/i.test(raw)) {
    return new AiError(
      t.byo ? `${name} doesn't know the model "${t.model}". Pick another one in Team settings.` : "The AI model is unavailable.",
      502,
    );
  }
  if (status === 429 || /rate limit/i.test(raw)) return new AiError("Rate limit hit, wait a minute and retry.", 502);
  if (status >= 500 || /overload|server error/i.test(raw)) {
    return new AiError("The model is busy right now, try again in a moment.", 502);
  }
  return new AiError((raw || `${name} refused the request (${status}).`).slice(0, 200), 502);
}

async function post(t: AiTarget, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number) {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const why = e instanceof Error && e.name === "TimeoutError" ? "took too long" : "couldn't be reached";
    throw new AiError(`${PROVIDER_LABELS[t.provider]} ${why}. Try again in a moment.`, 502);
  }
  const j: unknown = await res.json().catch(() => null);
  if (!res.ok) throw providerError(t, res.status, j);
  return j as Record<string, any>;
}

/** The first JSON object in model text, as text (fences and chatter removed). */
export function jsonText(text: string): string {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new AiError("The model returned unusable JSON, try again.", 502);
  return m[0];
}

const JSON_ONLY = "You output strict JSON only. No markdown fences, no commentary.";

/* --------------------------------------------------- OpenAI-style chat --- */

async function chatCompletions(t: AiTarget, r: AiRequest, timeoutMs: number): Promise<string> {
  const url = t.provider === "compatible" ? `${t.baseUrl}/chat/completions` : CHAT_URLS[t.provider as keyof typeof CHAT_URLS];
  const userContent = r.images?.length
    ? [
      { type: "text", text: r.user },
      ...r.images.map((u) => ({ type: "image_url", image_url: { url: u, detail: "low" } })),
    ]
    : r.user;
  const messages: unknown[] = [];
  const system = [r.json ? JSON_ONLY : "", r.system ?? ""].filter(Boolean).join(" ");
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: userContent });

  const body: Record<string, unknown> = { model: t.model, messages };
  if (t.provider === "openai") {
    // gpt-5+ rejects temperature and wants max_completion_tokens (openaiModel.ts).
    Object.assign(body, chatSettings(t.model, { temperature: r.temperature, maxTokens: r.maxTokens, effort: r.effort }));
  } else {
    body["max_tokens"] = r.maxTokens;
    if (r.temperature !== undefined) body["temperature"] = r.temperature;
  }
  // OpenAI and Gemini enforce JSON mode. OpenRouter and local servers vary by
  // model, so they get the instruction only and the reply is cleaned below.
  if (r.json && (t.provider === "openai" || t.provider === "gemini")) {
    body["response_format"] = { type: "json_object" };
  }

  const headers: Record<string, string> = t.apiKey ? { Authorization: `Bearer ${t.apiKey}` } : {};
  if (t.provider === "openrouter") {
    const site = Deno.env.get("SITE_URL");
    if (site) headers["HTTP-Referer"] = site;
    headers["X-Title"] = "Sosial";
  }
  const j = await post(t, url, headers, body, timeoutMs);
  return String(j?.choices?.[0]?.message?.content ?? "");
}

/** OpenAI Responses API: the one OpenAI path with hosted web search. */
async function openaiResponses(t: AiTarget, r: AiRequest, timeoutMs: number): Promise<string> {
  const input = [r.json ? JSON_ONLY : "", r.system ?? "", r.user].filter(Boolean).join("\n\n");
  // Search and JSON mode can't be combined upstream: grounded calls go out as
  // text and the JSON is cut out of the reply.
  const body: Record<string, unknown> = {
    model: t.model,
    input,
    max_output_tokens: Math.max(r.maxTokens * 2, 16000),
    tools: [{ type: "web_search" }],
  };
  const j = await post(t, "https://api.openai.com/v1/responses", { Authorization: `Bearer ${t.apiKey}` }, body, timeoutMs);
  let text = "";
  for (const item of j?.output ?? []) {
    if (item?.type !== "message") continue;
    for (const part of item?.content ?? []) {
      if (part?.type === "output_text" && typeof part.text === "string") text += part.text;
    }
  }
  return text;
}

/* ----------------------------------------------------------- Anthropic --- */

/** Web search tool version: dynamic filtering on current models, basic before. */
function anthropicSearchType(model: string): string {
  return /^claude-(fable|mythos|opus-5|opus-4-[6-9]|sonnet-5|sonnet-4-6)/.test(model)
    ? "web_search_20260209"
    : "web_search_20250305";
}

/** Models that take the server-side refusal fallback. */
function anthropicFallback(model: string): boolean {
  return /^claude-(fable-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/.test(model);
}

async function anthropicMessages(t: AiTarget, r: AiRequest, timeoutMs: number): Promise<string> {
  const content: unknown[] = [
    ...(r.images ?? []).map((url) => ({ type: "image", source: { type: "url", url } })),
    { type: "text", text: r.user },
  ];
  const messages: { role: string; content: unknown }[] = [{ role: "user", content }];
  const system = [r.json ? JSON_ONLY : "", r.system ?? ""].filter(Boolean).join(" ");

  // Current Claude models think before answering, and that thinking counts
  // toward max_tokens, so leave room for the visible answer. Sampling
  // parameters (temperature) are rejected by current models and not sent.
  const body: Record<string, unknown> = {
    model: t.model,
    max_tokens: Math.min(Math.max(r.maxTokens * 4, 16000), 32000),
    messages,
  };
  if (system) body["system"] = system;
  if (r.search) body["tools"] = [{ type: anthropicSearchType(t.model), name: "web_search", max_uses: 5 }];

  const headers: Record<string, string> = {
    "x-api-key": t.apiKey,
    "anthropic-version": "2023-06-01",
  };
  if (anthropicFallback(t.model)) {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body["fallbacks"] = "default";
  }

  let text = "";
  // A long web-search turn can pause; sending the partial turn back resumes it.
  for (let round = 0; round < 3; round++) {
    const j = await post(t, "https://api.anthropic.com/v1/messages", headers, body, timeoutMs);
    for (const block of j?.content ?? []) {
      if (block?.type === "text" && typeof block.text === "string") text += block.text;
    }
    if (j?.stop_reason === "refusal") {
      throw new AiError("The model declined this request. Try rewording it.", 502);
    }
    if (j?.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: j.content });
  }
  return text;
}

/* -------------------------------------------------------------- public --- */

/** One model call. Throws AiError with a message that is safe to show. */
export async function aiComplete(t: AiTarget, r: AiRequest): Promise<string> {
  const timeoutMs = r.timeoutMs ?? 120_000;
  let text: string;
  if (t.provider === "anthropic") text = await anthropicMessages(t, r, timeoutMs);
  else if (t.provider === "openai" && r.search) text = await openaiResponses(t, r, timeoutMs);
  else text = await chatCompletions(t, r, timeoutMs);

  text = text.trim();
  if (!text) throw new AiError("The model sent back an empty reply, try again.", 502);
  return r.json ? jsonText(text) : text;
}

/** Speech to text. Only OpenAI has it here; returns null for other providers. */
export async function aiTranscribe(t: AiTarget, file: Blob, filename: string): Promise<string | null> {
  if (t.provider !== "openai") return null;
  const form = new FormData();
  form.append("file", file, filename || "video.mp4");
  form.append("model", Deno.env.get("OPENAI_TRANSCRIBE_MODEL") || "whisper-1");
  form.append("response_format", "text");
  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${t.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new AiError("The AI couldn't transcribe that video, try again later.", 502);
  }
  if (!res.ok) throw providerError(t, res.status, await res.json().catch(() => null));
  return (await res.text()).trim().slice(0, 15000);
}
