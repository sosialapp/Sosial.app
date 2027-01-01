// zap-agent · the AI half of Zap (docs/zap-plan.md, Phases 2 and 3).
// Called by the worker (apps/worker/src/zap.ts) and by the web server
// (apps/web/src/app/api/zap/automation), never by a browser.
//
// POST (Authorization: Bearer <INBOX_COPILOT_TOKEN or the service role key>)
//   { task, workspace_id, ... }
//   conversation  one comment or DM → { action, reply, reason, intent, facts_text }
//   voice         past replies and captions → { profile, habits } (habits: how
//                 they really spell, counted from `samples`)
//   post          one calendar day → { post }
//   rule          a request in plain words → { result: { rules, question } }
//   review        last week's numbers → { review } (weekly report, Phase 5)
//   chat          the Zap chat: history, account, tool results → { reply: { say, tools } } (Phase 7)
//   intent        one comment or DM → { intent } (the preview for accounts without Zap, Phase 6)
//   → 200 { ok: true, ..., model, byo, prompt_chars } or { ok: false, error, status }
//
// The AI only ever fills in a fixed form. The caller checks the answer and
// stores it as a proposal: this function sends and saves nothing. Replies and
// posts come back spelled the owner's way when the voice has habits.
//
// Cost: Zap has its own monthly limits (zap_consume, charged by the worker),
// so no AI credits are taken here. The workspace's own AI key is used when it
// has one, otherwise Sosial's.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { aiComplete, AiError, type AiTarget, loadWorkspaceAi, platformAi } from "../_shared/ai.ts";
import { loadBankForPrompt } from "../_shared/contentBank.ts";
import { noDash, noDashDeep } from "../_shared/noDash.ts";
import { cleanCard } from "../_shared/styleCard.ts";
import {
  applySpelling, habitsFor, measureHabits, readGroups, readHabits, spellingLine, spellingPrompt, wordCounts,
} from "../_shared/spelling.ts";
import {
  chatPrompt, clip, conversationPrompt, describe, fenced, intentPrompt, postPrompt, type PostNetwork, readVoice, reviewPrompt, rulePrompt,
  type ThreadLine, voicePrompt,
} from "./prompts.ts";

type Body = Record<string, unknown>;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(req: Request): boolean {
  const header = req.headers.get("Authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  return [Deno.env.get("INBOX_COPILOT_TOKEN") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""]
    .some((secret) => sameSecret(token, secret));
}

/** The text at the owner's own spelling rates, unless that no longer fits. */
function spelled(text: string, scope: string, limit: number, habits: ReturnType<typeof readHabits>): string {
  const out = applySpelling(text, habitsFor(habits, scope));
  return out.length > limit && text.length <= limit ? text : out;
}

const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const texts = (v: unknown, max: number, chars: number): string[] => list(v, max).map((x) => clip(x, chars)).filter(Boolean);

async function ask(
  target: AiTarget,
  prompt: { system: string; user: string },
  opts: { json: boolean; temperature: number; maxTokens: number; timeoutMs: number; effort?: "low" },
): Promise<string> {
  return await aiComplete(target, { system: prompt.system, user: prompt.user, ...opts });
}

serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only", status: 405 }, 405);
  if (!authorized(req)) return json({ ok: false, error: "Not allowed.", status: 401 }, 401);

  const supaUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supaUrl || !serviceKey) return json({ ok: false, error: "Function misconfigured.", status: 500 }, 500);

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Body must be JSON.", status: 400 }, 400);
  }
  const task = body["task"];
  if (task !== "conversation" && task !== "voice" && task !== "post" && task !== "rule" && task !== "review" && task !== "intent" && task !== "chat") {
    return json({ ok: false, error: "Unknown task.", status: 400 }, 400);
  }
  const workspaceId = clip(body["workspace_id"], 64);
  if (!workspaceId) return json({ ok: false, error: "workspace_id is required.", status: 400 }, 400);

  // The workspace's own key first, then Sosial's.
  const target = (await loadWorkspaceAi(supaUrl, serviceKey, workspaceId)) ?? platformAi();
  if (!target) return json({ ok: false, error: "AI isn't set up on this server.", status: 402 });

  const done = (prompt: { system: string; user: string }, extra: Body) =>
    json({ ok: true, ...extra, model: target.model, byo: target.byo, prompt_chars: prompt.system.length + prompt.user.length });
  const voice = readVoice(body["voice"]);
  const habits = readHabits((body["voice"] as Body | undefined)?.["habits"]);
  const pageFacts = clip(body["page_facts"], 6000);

  try {
    if (task === "conversation") {
      const kind = body["kind"] === "message" ? "message" : body["kind"] === "comment" ? "comment" : null;
      const text = clip(body["text"], 4000);
      if (!kind || !text) return json({ ok: false, error: "kind and text are required.", status: 400 }, 400);
      const limit = Math.max(50, Math.min(Number(body["limit"]) || 1000, 10000));
      const thread: ThreadLine[] = (Array.isArray(body["thread"]) ? body["thread"] : [])
        .slice(-8)
        .map((m: any) => ({ from_me: m?.from_me === true, text: clip(m?.text, 600) }))
        .filter((m) => m.text);
      const bank = await loadBankForPrompt(supaUrl, serviceKey, workspaceId, text, undefined, 4);
      const prompt = conversationPrompt({
        kind,
        platform: clip(body["platform"], 30),
        authorName: clip(body["author_name"], 80),
        text,
        thread,
        parent: clip(body["parent"], 1000),
        limit,
        role: describe(body["role"], 4000),
        goals: describe(body["goals"], 600),
        facts: (pageFacts ? `\nFrom this account's own link page and shop:\n${fenced(pageFacts)}` : "") + bank.facts,
        voice,
        bankStyle: bank.style,
      });
      const raw = await ask(target, prompt, { json: true, temperature: 0.5, maxTokens: 600, timeoutMs: 60_000 });
      const parsed = JSON.parse(raw) as Body;
      return done(prompt, {
        action: parsed.action,
        reply: spelled(noDash(clip(parsed.reply, limit + 200)), "replies", limit, habits),
        reason: clip(parsed.reason, 160),
        intent: parsed.intent,
        // The worker checks prices and links in the reply against this.
        facts_text: bank.facts.slice(0, 10000),
      });
    }

    if (task === "voice") {
      const replies = list(body["replies"], 40)
        .map((e: any) => ({ source: clip(e?.source, 20), asked: clip(e?.asked, 300), said: clip(e?.said, 500) }))
        .filter((e) => e.said);
      const captions = texts(body["captions"], 15, 700);
      if (!replies.length && !captions.length) return json({ ok: false, error: "Nothing to learn from.", status: 400 }, 400);
      const prompt = voicePrompt(replies, captions, clip(body["measured"], 1000));
      const samples = list(body["samples"], 600)
        .map((s: any) => ({ scope: clip(s?.scope, 30), text: clip(s?.text, 3000) }))
        .filter((s) => s.scope && s.text);
      const counts = wordCounts(samples.map((s) => s.text));
      const [raw, groups] = await Promise.all([
        ask(target, prompt, { json: false, temperature: 0.2, maxTokens: 700, timeoutMs: 40_000 }),
        // Without the model's help the well known spellings still count.
        counts.length
          ? ask(target, spellingPrompt(counts), { json: true, temperature: 0, maxTokens: 2500, timeoutMs: 40_000, effort: "low" })
            .then((r) => JSON.parse(r)).catch(() => null)
          : null,
      ]);
      const learned = measureHabits(samples, readGroups(groups, counts));
      const line = spellingLine(learned["all"] ?? learned["replies"]);
      return done(prompt, { profile: [line, noDash(cleanCard(raw, 1800))].filter(Boolean).join("\n"), habits: learned });
    }

    if (task === "post") {
      const networks: PostNetwork[] = list(body["networks"], 12)
        .map((n: any): PostNetwork => ({
          provider: clip(n?.provider, 30),
          limit: Math.max(50, Math.min(Number(n?.limit) || 500, 5000)),
          needs: n?.needs === "media" ? "media" : "none",
        }))
        .filter((n) => n.provider);
      if (!networks.length) return json({ ok: false, error: "No networks to write for.", status: 400 }, 400);
      const prompt = postPrompt({
        when: clip(body["when"], 80),
        networks,
        role: describe(body["role"], 4000),
        goals: describe(body["goals"], 600),
        facts: pageFacts,
        notes: list(body["notes"], 10).map((n: any) => ({ title: clip(n?.title, 120), body: clip(n?.body, 900) })),
        media: list(body["media"], 12).map((m: any) => ({ kind: clip(m?.kind, 10), about: clip(m?.about, 300) })),
        recent: texts(body["recent"], 30, 200),
        voice,
        performance: {
          more: texts((body["performance"] as Body | undefined)?.["more"], 3, 140),
          less: texts((body["performance"] as Body | undefined)?.["less"], 3, 140),
        },
        brief: clip(body["brief"], 600) || undefined,
      });
      const raw = await ask(target, prompt, { json: true, temperature: 0.8, maxTokens: 2500, timeoutMs: 42_000 });
      const post = noDashDeep(JSON.parse(raw)) as Body;
      const captions = post?.["captions"];
      if (captions && typeof captions === "object") {
        for (const n of networks) {
          const c = (captions as Body)[n.provider];
          if (typeof c === "string") (captions as Body)[n.provider] = spelled(c, n.provider, n.limit, habits);
        }
      }
      return done(prompt, { post });
    }

    if (task === "chat") {
      const history = list(body["history"], 40).map((t: any) => ({
        role: t?.role === "user" ? "user" as const : "zap" as const,
        text: clip(t?.text, 2000),
      })).filter((t) => t.text);
      if (!history.length) return json({ ok: false, error: "history is required.", status: 400 }, 400);
      const results = list(body["results"], 6).map((r: any) => ({ name: clip(r?.name, 40), result: clip(r?.result, 6000) }));
      const prompt = chatPrompt({ context: clip(body["context"], 6000), history, results, today: clip(body["today"], 80) || new Date().toUTCString() });
      const raw = await ask(target, prompt, { json: true, temperature: 0.4, maxTokens: 1200, timeoutMs: 45_000, effort: "low" });
      return done(prompt, { reply: noDashDeep(JSON.parse(raw)) });
    }

    if (task === "intent") {
      const text = clip(body["text"], 1000);
      if (!text) return json({ ok: false, error: "text is required.", status: 400 }, 400);
      const prompt = intentPrompt({ kind: body["kind"] === "message" ? "message" : "comment", text });
      const raw = await ask(target, prompt, { json: true, temperature: 0, maxTokens: 30, timeoutMs: 20_000 });
      const intent = String((JSON.parse(raw) as { intent?: unknown }).intent ?? "other").toLowerCase().trim();
      return done(prompt, { intent });
    }

    if (task === "review") {
      const stats = clip(body["stats"], 12000);
      if (!stats) return json({ ok: false, error: "stats are required.", status: 400 }, 400);
      const prompt = reviewPrompt({ stats, role: describe(body["role"], 2000), goals: describe(body["goals"], 600) });
      const raw = await ask(target, prompt, { json: true, temperature: 0.3, maxTokens: 900, timeoutMs: 45_000 });
      return done(prompt, { review: noDashDeep(JSON.parse(raw)) });
    }

    const text = clip(body["text"], 1500);
    if (!text) return json({ ok: false, error: "text is required.", status: 400 }, 400);
    const prompt = rulePrompt({
      text,
      channels: list(body["channels"], 40).map((c: any) => ({
        label: clip(c?.label, 120),
        comments: c?.comments === true,
        messages: c?.messages === true,
        dm_commenter: c?.dm_commenter === true,
      })),
      existing: texts(body["existing"], 40, 200),
      facts: pageFacts,
      voice,
    });
    const raw = await ask(target, prompt, { json: true, temperature: 0.3, maxTokens: 2000, timeoutMs: 60_000, effort: "low" });
    return done(prompt, { result: noDashDeep(JSON.parse(raw)) });
  } catch (e) {
    const message = e instanceof AiError ? e.message : "The AI sent back an unusable answer.";
    return json({ ok: false, error: message.slice(0, 200), status: 502 });
  }
});
