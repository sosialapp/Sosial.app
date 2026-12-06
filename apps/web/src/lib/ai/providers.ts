/**
 * Bring your own AI key (p202): the providers a workspace can plug in, and a
 * one-shot connection test used before a key is saved.
 *
 * Mirror of supabase/functions/_shared/ai.ts, KEEP the provider ids, endpoints
 * and default models IN LOCKSTEP. The edge functions do the real calls; this
 * file only needs enough to prove a key and model work.
 */

export type AiProviderId = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'compatible';

export interface AiProviderInfo {
  id: AiProviderId;
  label: string;
  defaultModel: string;
  /** example model ids shown as suggestions */
  models: string[];
  keyPlaceholder: string;
  keyUrl?: string;
  /** compatible only: needs a base URL, key optional */
  needsBaseUrl?: boolean;
  /** what it can't do here, shown under the picker */
  note?: string;
}

export const AI_PROVIDERS: AiProviderInfo[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna'],
    keyPlaceholder: 'sk-...',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-opus-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    keyPlaceholder: 'sk-ant-...',
    keyUrl: 'https://platform.claude.com/settings/keys',
    note: 'Video transcripts need OpenAI; other AI features work.',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    defaultModel: 'gemini-flash-latest',
    models: ['gemini-flash-latest', 'gemini-3.8-flash'],
    keyPlaceholder: 'AIza...',
    keyUrl: 'https://aistudio.google.com/apikey',
    note: 'No live web search or video transcripts; other AI features work.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'openrouter/auto',
    models: ['openrouter/auto'],
    keyPlaceholder: 'sk-or-...',
    keyUrl: 'https://openrouter.ai/keys',
    note: 'One key for hundreds of models. No live web search or video transcripts.',
  },
  {
    id: 'compatible',
    label: 'Your own server',
    defaultModel: 'llama3.3',
    models: [],
    keyPlaceholder: 'Optional',
    needsBaseUrl: true,
    note: 'Any OpenAI-compatible server, such as Ollama, LM Studio or vLLM.',
  },
];

export function providerInfo(id: string): AiProviderInfo | undefined {
  return AI_PROVIDERS.find((p) => p.id === id);
}

/**
 * BYO AI is a self-hosted feature: off unless the operator sets
 * AI_BYO_ENABLED=1. A shared multi-tenant host should leave it off and never stores
 * customers' provider keys; AI there always runs on Sosial's key and credits.
 * The edge functions check the same variable (_shared/ai.ts).
 */
export function byoAiEnabled(): boolean {
  return process.env.AI_BYO_ENABLED === '1';
}

/**
 * Custom base URLs make the server fetch an address the user typed, so they
 * are off unless the operator turns them on (a self-hosted install).
 */
export function customBaseUrlAllowed(): boolean {
  return process.env.AI_ALLOW_CUSTOM_BASE_URL === '1';
}

/** A clean http(s) base URL without a trailing slash, or '' when it isn't one. */
export function cleanBaseUrl(raw: unknown): string {
  try {
    const u = new URL(String(raw ?? '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** "…a1B2": enough to recognise a key, never enough to use it. */
export function keyHint(key: string): string {
  const k = key.trim();
  return k.length >= 8 ? `…${k.slice(-4)}` : '';
}

const CHAT_URLS: Record<'openai' | 'gemini' | 'openrouter', string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

export interface AiTestInput {
  provider: AiProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
}

function explain(label: string, model: string, status: number, raw: string): string {
  if (status === 401 || status === 403 || /invalid.*key|incorrect api key|unauthori[sz]ed/i.test(raw)) {
    return `${label} rejected this key. Check it and paste it again.`;
  }
  if (status === 404 || /model.*(not found|does not exist|unknown)|no endpoints found/i.test(raw)) {
    return `${label} doesn't know the model "${model}". Check the spelling or pick another.`;
  }
  if (/insufficient_quota|exceeded.*quota|billing|credit balance|payment/i.test(raw)) {
    return `The key works, but the ${label} account is out of credit or quota.`;
  }
  if (status === 429) return `${label} is rate limiting this key. Wait a minute and try again.`;
  if (status >= 500) return `${label} is having trouble right now. Try again in a moment.`;
  return (raw || `${label} refused the test (${status}).`).slice(0, 200);
}

/**
 * Send one tiny request with this key and model. Any 2xx counts as working;
 * the reply text doesn't matter. Returns null when it works, else a message.
 */
export async function testAiProvider(input: AiTestInput): Promise<string | null> {
  const info = providerInfo(input.provider);
  if (!info) return 'Pick a provider.';
  let url: string;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: Record<string, unknown>;
  const ask = 'Reply with the word OK.';

  if (input.provider === 'anthropic') {
    url = 'https://api.anthropic.com/v1/messages';
    headers['x-api-key'] = input.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    body = { model: input.model, max_tokens: 1024, messages: [{ role: 'user', content: ask }] };
  } else {
    if (input.provider === 'compatible') {
      const base = cleanBaseUrl(input.baseUrl);
      if (!base) return 'Enter a base URL that starts with http:// or https://.';
      url = `${base}/chat/completions`;
    } else {
      url = CHAT_URLS[input.provider];
    }
    if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;
    body = { model: input.model, messages: [{ role: 'user', content: ask }] };
    // Newer OpenAI models only take max_completion_tokens; the rest use max_tokens.
    body[input.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = 1024;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    });
  } catch {
    return `Couldn't reach ${info.label}. Check the address and try again.`;
  }
  if (res.ok) return null;
  const j = (await res.json().catch(() => null)) as { error?: { message?: string } | string; message?: string } | null;
  const raw = typeof j?.error === 'string' ? j.error : String(j?.error?.message ?? j?.message ?? '');
  return explain(info.label, input.model, res.status, raw);
}
