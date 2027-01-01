// deno test --allow-env supabase/functions/_shared/ai.test.ts
//
// The provider adapters with fetch stubbed: what each provider is sent, and
// how its reply and its errors come back. No network, no keys.
import assert from "node:assert/strict";
import { chatSettings } from "./openaiModel.ts";
import { aiComplete, AiError, type AiTarget, cleanBaseUrl, FREE_ADAPT_MESSAGE, FREE_THREAD_MESSAGE, jsonText, loadWorkspaceAi, startAiCall } from "./ai.ts";

type Seen = { url: string; headers: Record<string, string>; body: any };

function stubFetch(replies: { status?: number; json: unknown }[]): Seen[] {
  const seen: Seen[] = [];
  let i = 0;
  globalThis.fetch = ((url: string, init: RequestInit) => {
    seen.push({
      url: String(url),
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    const r = replies[Math.min(i++, replies.length - 1)];
    return Promise.resolve(new Response(JSON.stringify(r.json), { status: r.status ?? 200 }));
  }) as typeof fetch;
  return seen;
}

const realFetch = globalThis.fetch;
function restore() {
  globalThis.fetch = realFetch;
}

const anthropic: AiTarget = { provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-x", byo: true };
const openrouter: AiTarget = { provider: "openrouter", model: "openrouter/auto", apiKey: "sk-or-x", byo: true };
const gemini: AiTarget = { provider: "gemini", model: "gemini-flash-latest", apiKey: "AIza-x", byo: true };

Deno.test("cleanBaseUrl keeps http(s) only and drops trailing slashes", () => {
  assert.equal(cleanBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(cleanBaseUrl(" https://ai.example.com/v1 "), "https://ai.example.com/v1");
  assert.equal(cleanBaseUrl("ftp://x"), "");
  assert.equal(cleanBaseUrl("https://user:pw@x.com"), "");
  assert.equal(cleanBaseUrl("not a url"), "");
});

Deno.test("jsonText cuts the object out of fenced or chatty replies", () => {
  assert.equal(jsonText('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(jsonText('Sure! {"posts":["x"]} hope it helps'), '{"posts":["x"]}');
  assert.throws(() => jsonText("no json here"), AiError);
});

Deno.test("anthropic: messages API shape, fallback on, no temperature, text joined", async () => {
  const seen = stubFetch([{ json: { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: '{"ok":' }, { type: "text", text: "true}" }] } }]);
  try {
    const out = await aiComplete(anthropic, { system: "Be brief.", user: "Hi", json: true, temperature: 0.9, maxTokens: 500 });
    assert.equal(out, '{"ok":true}');
    const s = seen[0];
    assert.equal(s.url, "https://api.anthropic.com/v1/messages");
    assert.equal(s.headers["x-api-key"], "sk-ant-x");
    assert.equal(s.headers["anthropic-version"], "2023-06-01");
    assert.equal(s.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
    assert.equal(s.body.fallbacks, "default");
    assert.equal(s.body.temperature, undefined);
    assert.ok(s.body.max_tokens >= 16000);
    assert.match(s.body.system, /strict JSON only/);
    assert.match(s.body.system, /Be brief\./);
  } finally {
    restore();
  }
});

Deno.test("anthropic: web search tool, images first, pause_turn resumes", async () => {
  const seen = stubFetch([
    { json: { stop_reason: "pause_turn", content: [{ type: "text", text: "half " }] } },
    { json: { stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } },
  ]);
  try {
    const out = await aiComplete(anthropic, { user: "News?", images: ["https://img/x.png"], search: true, maxTokens: 300 });
    assert.equal(out, "half done");
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0].body.tools, [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }]);
    assert.deepEqual(seen[0].body.messages[0].content[0], { type: "image", source: { type: "url", url: "https://img/x.png" } });
    assert.equal(seen[1].body.messages[1].role, "assistant");
  } finally {
    restore();
  }
});

Deno.test("anthropic: a haiku model gets no fallback; a refusal becomes a clear error", async () => {
  const seen = stubFetch([{ json: { stop_reason: "refusal", content: [] } }]);
  try {
    await assert.rejects(
      aiComplete({ ...anthropic, model: "claude-haiku-5-5" }, { user: "x", maxTokens: 100 }),
      /declined/,
    );
    assert.equal(seen[0].headers["anthropic-beta"], undefined);
    assert.equal(seen[0].body.fallbacks, undefined);
  } finally {
    restore();
  }
});

Deno.test("openrouter: chat completions, no JSON mode, attribution headers", async () => {
  const seen = stubFetch([{ json: { choices: [{ message: { content: '```json\n{"posts":["a"]}\n```' } }] } }]);
  try {
    const out = await aiComplete(openrouter, { user: "x", json: true, temperature: 0.5, maxTokens: 200 });
    assert.equal(out, '{"posts":["a"]}');
    assert.equal(seen[0].url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(seen[0].headers.Authorization, "Bearer sk-or-x");
    assert.equal(seen[0].body.response_format, undefined);
    assert.equal(seen[0].body.max_tokens, 200);
    assert.equal(seen[0].body.temperature, 0.5);
  } finally {
    restore();
  }
});

Deno.test("gemini: OpenAI-compatible endpoint with JSON mode", async () => {
  const seen = stubFetch([{ json: { choices: [{ message: { content: '{"a":1}' } }] } }]);
  try {
    await aiComplete(gemini, { user: "x", json: true, maxTokens: 100 });
    assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.deepEqual(seen[0].body.response_format, { type: "json_object" });
  } finally {
    restore();
  }
});

Deno.test("provider errors read as next steps for the workspace's own key", async () => {
  stubFetch([{ status: 401, json: { error: { message: "invalid x-api-key" } } }]);
  try {
    await assert.rejects(aiComplete(anthropic, { user: "x", maxTokens: 10 }), /Anthropic rejected the AI key\. Update it in Team settings\./);
  } finally {
    restore();
  }
  stubFetch([{ status: 404, json: { error: { message: "model not found" } } }]);
  try {
    await assert.rejects(aiComplete(gemini, { user: "x", maxTokens: 10 }), /doesn't know the model "gemini-flash-latest"/);
  } finally {
    restore();
  }
});

Deno.test("hosted (AI_BYO_ENABLED unset): a workspace key is never looked up", async () => {
  Deno.env.delete("AI_BYO_ENABLED");
  const seen = stubFetch([{ json: [{ provider: "anthropic", model: "claude-opus-5-5", base_url: null, api_key: "sk-ant-x" }] }]);
  try {
    assert.equal(await loadWorkspaceAi("https://db.example", "service", "ws-1"), null);
    assert.equal(seen.length, 0);
  } finally {
    restore();
  }
});

Deno.test("self-hosted (AI_BYO_ENABLED=1): the workspace key is used, custom URLs need their own switch", async () => {
  Deno.env.set("AI_BYO_ENABLED", "1");
  try {
    stubFetch([{ json: [{ provider: "anthropic", model: "claude-opus-5-5", base_url: null, api_key: "sk-ant-x" }] }]);
    assert.deepEqual(await loadWorkspaceAi("https://db.example", "service", "ws-1"), {
      provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-x", byo: true,
    });
    Deno.env.delete("AI_ALLOW_CUSTOM_BASE_URL");
    stubFetch([{ json: [{ provider: "compatible", model: "llama3.3", base_url: "http://ollama:11434/v1", api_key: null }] }]);
    assert.equal(await loadWorkspaceAi("https://db.example", "service", "ws-1"), null);
  } finally {
    Deno.env.delete("AI_BYO_ENABLED");
    restore();
  }
});

/** Supabase answered by path; every request path is recorded in order. */
function stubGate(limited: boolean | "broken"): string[] {
  const paths: string[] = [];
  const json = (v: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(v), { status }));
  globalThis.fetch = ((url: string) => {
    const u = String(url);
    paths.push(u.replace("https://db.test", "").split("?")[0]);
    if (u.includes("/auth/v1/user")) return json({ id: "u1" });
    if (u.includes("/rpc/free_rules_apply")) return limited === "broken" ? json({}, 500) : json(limited);
    if (u.includes("/workspace_ai")) return json([]);
    if (u.includes("/workspace")) return json([{ workspace_id: "w1", id: "w1", owner_id: "u1", status: "active", role: "owner" }]);
    return json({ ok: false, reason: "stop here", message: "stop here" });
  }) as typeof fetch;
  return paths;
}
const gateCtx = { supaUrl: "https://db.test", anonKey: "a", serviceKey: "s", authHeader: "Bearer t", geminiKey: "g" } as unknown as Parameters<typeof startAiCall>[0];

Deno.test("free plan: threads and adapting are refused before any charge", async () => {
  try {
    for (const action of ["thread", "adapt"] as const) {
      const paths = stubGate(true);
      const r = await startAiCall(gateCtx, action, "r1", "w1");
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.equal(r.status, 402);
        assert.equal(r.message, action === "thread" ? FREE_THREAD_MESSAGE : FREE_ADAPT_MESSAGE);
      }
      assert.equal(paths.at(-1), "/rest/v1/rpc/free_rules_apply");
    }
  } finally {
    restore();
  }
});

Deno.test("free plan: single posts, one-version callers, paid plans and a failed check go on", async () => {
  Deno.env.set("OPENAI_API_KEY", "test");
  try {
    const cases = [["post", true, false], ["adapt", true, true], ["thread", false, false], ["thread", "broken", false]] as const;
    for (const [action, limited, one] of cases) {
      const paths = stubGate(limited);
      const r = await startAiCall(gateCtx, action, "r1", "w1", one);
      if (!r.ok) assert.ok(r.message !== FREE_THREAD_MESSAGE && r.message !== FREE_ADAPT_MESSAGE);
      assert.equal(paths.includes("/rest/v1/rpc/free_rules_apply"), action !== "post");
      assert.equal(paths.at(-1), "/rest/v1/rpc/ai_consume_credits");
    }
  } finally {
    restore();
  }
});

Deno.test("openai: a low effort goes to thinking models only", () => {
  assert.equal(chatSettings("gpt-6-luna", { maxTokens: 100, effort: "low" }).reasoning_effort, "low");
  assert.equal("reasoning_effort" in chatSettings("gpt-6-luna", { maxTokens: 100 }), false);
  assert.equal("reasoning_effort" in chatSettings("gpt-4o-mini", { maxTokens: 100, effort: "low" }), false);
  assert.equal("reasoning_effort" in chatSettings("gpt-5-chat-latest", { maxTokens: 100, effort: "low" }), false);
});
