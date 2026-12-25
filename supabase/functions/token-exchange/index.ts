// token-exchange · mobile OAuth token swaps that need a client secret
//
// The mobile app used to call provider token endpoints itself with
// EXPO_PUBLIC_*_SECRET values, which ships every secret inside the APK. This
// function holds the secrets instead and performs only the secret-bearing
// call; the app keeps its own profile reads and storage logic.
//
// POST { provider, grant, code?, redirect_uri?, refresh_token?, access_token?, scope? }
//   provider: tiktok | google | linkedin | pinterest | dropbox
//             | facebook | instagram | threads
//   grant:    authorization_code | refresh_token
//             | long_lived (facebook / instagram / threads short → 60-day token)
//             | granted_pages (facebook: which Pages the login shared, { page_ids, sees_pages })
// → 200 with the provider's token JSON passed through verbatim (success OR
//   provider refusal), so the app's existing parsers and error messages work
//   unchanged. Server-side problems come back as 200 { config_error }.
//   · 401 unauthenticated
//
// Errors ride in 200 bodies because Cloudflare in front of the gateway
// replaces 4xx/5xx bodies (see oauth-exchange).
//
// Supabase secrets: TT_CLIENT_KEY, TT_CLIENT_SECRET, YT_CLIENT_ID,
// YT_CLIENT_SECRET (or GOOGLE_CLIENT_ID/SECRET), LI_CLIENT_ID,
// LI_CLIENT_SECRET, PIN_CLIENT_ID, PIN_CLIENT_SECRET, DROPBOX_APP_KEY,
// DROPBOX_APP_SECRET, META_APP_ID, META_APP_SECRET, IG_APP_ID, IG_APP_SECRET,
// THREADS_APP_ID, THREADS_APP_SECRET.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { fbGrants } from "../_shared/fbGrants.ts";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

const reply = (payload: unknown, status = 200): Response =>
  Response.json(payload, { status, headers: CORS });
const configError = (msg: string): Response => reply({ config_error: msg });

const env = (k: string): string => Deno.env.get(k) ?? "";
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const FB_GRAPH = "https://graph.facebook.com/v27.0";
const IG_GRAPH = "https://graph.instagram.com";
const THREADS_API = "https://graph.threads.net";

interface Req {
  grant: string;
  code: string;
  redirect_uri: string;
  refresh_token: string;
  access_token: string;
  scope: string;
}

async function passthrough(r: Response): Promise<Response> {
  let j: unknown;
  try {
    j = await r.json();
  } catch {
    j = { error: `HTTP ${r.status}` };
  }
  return reply(j ?? {});
}

function postForm(url: string, params: Record<string, string>, basic?: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(basic ? { Authorization: `Basic ${basic}` } : {}),
    },
    body: new URLSearchParams(params).toString(),
  });
}

/** Standard OAuth2 code / refresh grants with the credential pair in the body. */
function bodyCreds(
  url: string,
  idKey: string,
  id: string,
  secret: string,
  b: Req,
): Promise<Response> | null {
  const creds = { [idKey]: id, client_secret: secret };
  if (b.grant === "authorization_code") {
    return postForm(url, { ...creds, grant_type: "authorization_code", code: b.code, redirect_uri: b.redirect_uri });
  }
  if (b.grant === "refresh_token") {
    return postForm(url, { ...creds, grant_type: "refresh_token", refresh_token: b.refresh_token });
  }
  return null;
}

async function exchange(provider: string, b: Req): Promise<Response> {
  switch (provider) {
    case "tiktok": {
      const key = env("TT_CLIENT_KEY"), secret = env("TT_CLIENT_SECRET");
      if (!key || !secret) return configError("TikTok is not configured yet.");
      const r = bodyCreds("https://open.tiktokapis.com/v2/oauth/token/", "client_key", key, secret, b);
      return r ? passthrough(await r) : configError("Unsupported grant for TikTok.");
    }
    case "google": {
      const id = env("YT_CLIENT_ID") || env("GOOGLE_CLIENT_ID");
      const secret = env("YT_CLIENT_SECRET") || env("GOOGLE_CLIENT_SECRET");
      if (!id || !secret) return configError("Google is not configured yet.");
      const r = bodyCreds("https://oauth2.googleapis.com/token", "client_id", id, secret, b);
      return r ? passthrough(await r) : configError("Unsupported grant for Google.");
    }
    case "linkedin": {
      const id = env("LI_CLIENT_ID"), secret = env("LI_CLIENT_SECRET");
      if (!id || !secret) return configError("LinkedIn is not configured yet.");
      const r = bodyCreds("https://www.linkedin.com/oauth/v2/accessToken", "client_id", id, secret, b);
      return r ? passthrough(await r) : configError("Unsupported grant for LinkedIn.");
    }
    case "dropbox": {
      const key = env("DROPBOX_APP_KEY"), secret = env("DROPBOX_APP_SECRET");
      if (!key || !secret) return configError("Dropbox is not configured yet.");
      const r = bodyCreds("https://api.dropboxapi.com/oauth2/token", "client_id", key, secret, b);
      return r ? passthrough(await r) : configError("Unsupported grant for Dropbox.");
    }
    case "pinterest": {
      const id = env("PIN_CLIENT_ID"), secret = env("PIN_CLIENT_SECRET");
      if (!id || !secret) return configError("Pinterest is not configured yet.");
      // HTTP Basic (base64 app_id:secret), NOT body creds.
      const basic = btoa(`${id}:${secret}`);
      const url = "https://api.pinterest.com/v5/oauth/token";
      if (b.grant === "authorization_code") {
        return passthrough(await postForm(url, { grant_type: "authorization_code", code: b.code, redirect_uri: b.redirect_uri }, basic));
      }
      if (b.grant === "refresh_token") {
        const p: Record<string, string> = { grant_type: "refresh_token", refresh_token: b.refresh_token };
        if (b.scope) p.scope = b.scope;
        return passthrough(await postForm(url, p, basic));
      }
      return configError("Unsupported grant for Pinterest.");
    }
    case "facebook": {
      const id = env("META_APP_ID"), secret = env("META_APP_SECRET");
      if (!id || !secret) return configError("Facebook is not configured yet.");
      if (b.grant === "authorization_code") {
        const q = new URLSearchParams({ client_id: id, redirect_uri: b.redirect_uri, client_secret: secret, code: b.code });
        return passthrough(await fetch(`${FB_GRAPH}/oauth/access_token?${q}`));
      }
      if (b.grant === "long_lived") {
        const q = new URLSearchParams({
          grant_type: "fb_exchange_token", client_id: id, client_secret: secret, fb_exchange_token: b.access_token,
        });
        return passthrough(await fetch(`${FB_GRAPH}/oauth/access_token?${q}`));
      }
      if (b.grant === "granted_pages") {
        return reply((await fbGrants(FB_GRAPH, id, secret, b.access_token)) ?? {});
      }
      return configError("Unsupported grant for Facebook.");
    }
    case "instagram": {
      const id = env("IG_APP_ID"), secret = env("IG_APP_SECRET");
      if (!id || !secret) return configError("Instagram is not configured yet.");
      if (b.grant === "authorization_code") {
        return passthrough(await postForm("https://api.instagram.com/oauth/access_token", {
          client_id: id, client_secret: secret, grant_type: "authorization_code", redirect_uri: b.redirect_uri, code: b.code,
        }));
      }
      if (b.grant === "long_lived") {
        const q = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: secret, access_token: b.access_token });
        return passthrough(await fetch(`${IG_GRAPH}/access_token?${q}`));
      }
      return configError("Unsupported grant for Instagram.");
    }
    case "threads": {
      const id = env("THREADS_APP_ID"), secret = env("THREADS_APP_SECRET");
      if (!id || !secret) return configError("Threads is not configured yet.");
      if (b.grant === "authorization_code") {
        return passthrough(await postForm(`${THREADS_API}/oauth/access_token`, {
          client_id: id, client_secret: secret, code: b.code, grant_type: "authorization_code", redirect_uri: b.redirect_uri,
        }));
      }
      if (b.grant === "long_lived") {
        // GET-only per docs; POST makes the router read access_token as an object id.
        const q = new URLSearchParams({ grant_type: "th_exchange_token", client_secret: secret, access_token: b.access_token });
        return passthrough(await fetch(`${THREADS_API}/access_token?${q}`));
      }
      return configError("Unsupported grant for Threads.");
    }
    default:
      return configError(`Unknown provider: ${provider.slice(0, 40)}.`);
  }
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return configError("POST only");

  const supaUrl = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  if (!supaUrl || !anonKey) return configError("Function misconfigured.");

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return reply({ error: "Sign in first." }, 401);
  try {
    const me = await fetch(`${supaUrl}/auth/v1/user`, { headers: { Authorization: authHeader, apikey: anonKey } });
    if (!me.ok) return reply({ error: "Sign in first." }, 401);
  } catch {
    return reply({ error: "Sign in first." }, 401);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return configError("Body must be JSON.");
  }
  const b: Req = {
    grant: str(body.grant),
    code: str(body.code),
    redirect_uri: str(body.redirect_uri),
    refresh_token: str(body.refresh_token),
    access_token: str(body.access_token),
    scope: str(body.scope),
  };
  if (b.grant === "authorization_code" && (!b.code || !b.redirect_uri)) {
    return configError("code and redirect_uri required.");
  }
  if (b.grant === "refresh_token" && !b.refresh_token) return configError("refresh_token required.");
  if ((b.grant === "long_lived" || b.grant === "granted_pages") && !b.access_token) return configError("access_token required.");

  try {
    return await exchange(str(body.provider), b);
  } catch (e) {
    return configError(`Exchange failed (${String(e).slice(0, 120)}).`);
  }
});
