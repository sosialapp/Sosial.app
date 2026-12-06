// generate-social · metered model relay for the mobile AI writers.
//
// The mobile app builds rich, channel-aware prompts on-device (social.ts /
// carousel.ts). Rather than ship a provider key in the bundle, the exact
// bypass that left mobile AI unmetered, the app posts the finished prompt
// here and the key stays server-side. Every call is gated against the same
// AI credit ledger the web app uses, so Free gets its 20 credits and paid
// plans draw from their allowance.
//
// POST { prompt, grounding?, action?, request_id?, useBank?, bankQuery?, bank_id?, workspace_id? }
//   → 200 { raw: <parsed model JSON>, bank: [{ id, kind, title }] }
//   · 400 malformed · 401 unauthenticated · 402 not configured / out of
//     credits · 502 upstream failure (charge refunded)
//
// Content bank (p183): the prompt is built on the phone, so the server can't
// tell the topic from the boilerplate. It always adds the brand profile and
// pinned items, and searches the rest only when the app sends `bankQuery`
// (the user's topic). useBank: false turns it off.
//
// `action` picks the credit cost (post 2, thread 3, adapt 2, rewrite 1,
// longform 5 …); unknown values fall back to the cheapest cost. `grounding`
// turns on web search for time-sensitive topics where the provider has it
// (OpenAI, Anthropic). A workspace with its own AI key (p202, _shared/ai.ts)
// is not charged credits.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { newRequestId, type AiGateContext } from "../_shared/usage.ts";
import { type AiAction, AI_CREDIT_COSTS } from "../_shared/aiCredits.ts";
import { aiComplete, AiError, startAiCall } from "../_shared/ai.ts";
import { type BankUsed, loadBankForPrompt } from "../_shared/contentBank.ts";

const MAX_PROMPT = 20000;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

function bad(msg: string, status = 400): Response {
  return Response.json({ error: msg }, { status, headers: CORS });
}

function isAction(v: unknown): v is AiAction {
  return typeof v === "string" && v in AI_CREDIT_COSTS;
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return bad("POST only", 405);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!supaUrl || !anonKey) return bad("Function misconfigured.", 500);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return bad("Sign in first.", 401);
  try {
    const me = await fetch(`${supaUrl}/auth/v1/user`, {
      headers: { Authorization: authHeader, apikey: anonKey },
    });
    if (!me.ok) return bad("Sign in first.", 401);
  } catch {
    return bad("Sign in first.", 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("Body must be JSON.");
  }

  const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
  if (!prompt) return bad("prompt is required.");
  if (prompt.length > MAX_PROMPT) return bad("prompt is too long.");

  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const requestId =
    typeof body["request_id"] === "string" && body["request_id"]
      ? body["request_id"]
      : newRequestId();
  const ctx: AiGateContext = { supaUrl, serviceKey, authHeader, anonKey };

  // The workspace's own AI key when it has one (no credits), else Sosial's
  // key charged against the plan's credits.
  const action: AiAction = isAction(body["action"]) ? body["action"] : "post";
  const ai = await startAiCall(ctx, action, requestId, body["workspace_id"]);
  if (!ai.ok) return bad(ai.message, ai.status);
  const fail = async (msg: string): Promise<Response> => {
    await ai.refund();
    return bad(msg, 502);
  };

  let bank: { facts: string; style: string; used: BankUsed[] } = { facts: "", style: "", used: [] };
  if (body["useBank"] !== false && ai.workspaceId) {
    const query = typeof body["bankQuery"] === "string" ? body["bankQuery"] : "";
    bank = await loadBankForPrompt(supaUrl, serviceKey, ai.workspaceId, query, body["bank_id"]);
  }

  try {
    const text = await aiComplete(ai.target, {
      user: prompt + bank.facts + bank.style,
      json: true,
      maxTokens: 4096,
      search: body["grounding"] === true,
    });
    return Response.json({ raw: JSON.parse(text), bank: bank.used }, { headers: CORS });
  } catch (e) {
    const msg = e instanceof AiError ? e.message : "The model returned unusable JSON, try again.";
    return fail(msg.slice(0, 200));
  }
});
