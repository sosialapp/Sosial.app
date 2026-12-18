import { NextResponse } from 'next/server';
import { isBot } from '@/lib/linkPageServer';
import { SHORT_CODE_RE } from '@/lib/shortLinks';
import { clickSource } from '@/lib/shortLinkSource';
import { publicOrigin } from '@/lib/site';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

/**
 * A short link (p243): <site>/s/<code> counts the click (not for bots and
 * link previewers) and sends the visitor on. An unknown code goes to a short
 * "not found" page instead of guessing.
 */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  let target: string | null = null;
  if (SHORT_CODE_RE.test(code)) {
    try {
      const count = !isBot(req.headers.get('user-agent'));
      const source = clickSource(new URL(req.url), req.headers.get('referer'));
      const { data } = await supabaseAdmin().rpc('short_link_open', {
        p_code: code,
        p_count: count,
        p_source: source,
      });
      target = typeof data === 'string' ? data : null;
    } catch {
      // No database to ask (a server without its keys): the not-found page, never a crash.
    }
  }
  if (target && /^https?:\/\//i.test(target)) {
    return NextResponse.redirect(target, { status: 302, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer-when-downgrade' } });
  }
  const home = publicOrigin(req);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Link not found | Sosial</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f6f3ea;color:#1c1a14}main{max-width:26rem;padding:2rem;text-align:center}a{color:inherit;font-weight:700}</style></head><body><main><h1 style="font-size:1.4rem;margin:0 0 .5rem">This short link doesn’t exist</h1><p style="margin:0 0 1.25rem;opacity:.7">It may have been deleted, or the address was copied wrong.</p><a href="${home}/">Go to Sosial</a></main></body></html>`;
  return new NextResponse(html, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
