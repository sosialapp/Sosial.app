import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { checkSubmission, FORM_FILE_MAX, type FormFileAnswer, type FormStatus } from '@/lib/linkForms';
import { formFilePrefix, liveForm, liveFormStatus, storedSize, tooMany } from '@/lib/linkFormsServer';
import { clientIp, visitOf } from '@/lib/linkPageServer';

const CLOSED = 'This form is no longer accepting responses.';
const SOON = 'This form isn’t open yet.';

/** A form that isn't taking answers: 403 with where it stands, so the page can show it. */
const closedReply = (status: Exclude<FormStatus, { state: 'open' }>) =>
  NextResponse.json({ error: status.state === 'soon' ? SOON : CLOSED, status }, { status: 403, headers: { 'cache-control': 'no-store' } });

/**
 * GET /api/link/form?handle=&block=: whether a live form is taking answers
 * (p308). The page itself is cached, so it asks this for the limit.
 *
 *   200 { status: FormStatus }
 *   404 { error }   no such live form
 */
export async function GET(req: Request) {
  try {
    const ip = clientIp(req.headers) ?? 'unknown';
    if (tooMany(`form-status:${ip}`, 60, 10 * 60_000)) return NextResponse.json({ error: 'Try again in a few minutes.' }, { status: 429 });
    const q = new URL(req.url).searchParams;
    const admin = supabaseAdmin();
    const form = await liveForm(admin, q.get('handle'), q.get('block'));
    if (!form) return NextResponse.json({ error: 'This form isn’t taking answers right now.' }, { status: 404 });
    return NextResponse.json({ status: await liveFormStatus(admin, form) }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('[link/form]', e);
    return NextResponse.json({ error: 'This form isn’t taking answers right now. Try again later.' }, { status: 503 });
  }
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Answers one visitor may send to one form: per 10 minutes, and a form in all per hour. */
const PER_VISITOR = 5;
const PER_FORM_HOUR = 300;

/**
 * POST /api/link/form { handle, block, answers, hp }: a visitor sends a form
 * block from a published link page (p208). The answers are checked against
 * the questions in the live release (never the draft); files must be ones
 * uploaded for this form through /api/link/form/upload.
 *
 *   200 { ok: true }
 *   400 { error, errors? }   errors by question id, shown under each question
 *   404 { error }            no such live form
 *   429 { error }            too many from this visitor or for this form
 */
export async function POST(req: Request) {
  try {
    return await handle(req);
  } catch (e) {
    console.error('[link/form]', e);
    return NextResponse.json({ error: 'This form isn’t taking answers right now. Try again later.' }, { status: 503 });
  }
}

async function handle(req: Request) {
  const body = (await req.json().catch(() => null)) as { handle?: unknown; block?: unknown; answers?: unknown; hp?: unknown } | null;
  if (!body) return NextResponse.json({ error: 'That didn’t send. Try again.' }, { status: 400 });
  // The hidden box people never see: a bot filled it. Look like it worked.
  if (typeof body.hp === 'string' && body.hp.trim()) return NextResponse.json({ ok: true });

  const ip = clientIp(req.headers) ?? 'unknown';
  if (tooMany(`form:${ip}`, 20, 10 * 60_000)) return NextResponse.json({ error: 'You’ve sent a lot just now. Try again in a few minutes.' }, { status: 429 });

  const admin = supabaseAdmin();
  const form = await liveForm(admin, body.handle, body.block);
  if (!form) return NextResponse.json({ error: 'This form isn’t taking answers right now.' }, { status: 404 });
  // Not open yet, closed or full: said before any answers are checked.
  const now = await liveFormStatus(admin, form);
  if (now.state !== 'open') return closedReply(now);

  const checked = checkSubmission(form.fields, body.answers);
  if ('errors' in checked) return NextResponse.json({ error: 'Check the answers marked in red.', errors: checked.errors }, { status: 400 });
  if (!checked.answers.length) return NextResponse.json({ error: 'Answer at least one question.' }, { status: 400 });

  // Files: uploaded for this form, there, and within the size limit.
  const prefix = formFilePrefix(form.page.workspace_id, form.block.id);
  for (const a of checked.answers) {
    if (a.type !== 'file') continue;
    const file = a.value as FormFileAnswer;
    const size = prefix && file.key.startsWith(prefix) && !file.key.includes('..') ? await storedSize(file.key) : null;
    if (size === null || size <= 0 || size > FORM_FILE_MAX) {
      return NextResponse.json({ error: 'Check the answers marked in red.', errors: { [a.id]: 'Attach the file again.' } }, { status: 400 });
    }
    file.size = size;
  }

  const visit = visitOf(req.headers);
  const since = (ms: number) => new Date(Date.now() - ms).toISOString();
  const [mine, all] = await Promise.all([
    visit.visitor
      ? admin.from('link_form_responses').select('id', { count: 'exact', head: true }).eq('block_id', form.block.id).eq('visitor', visit.visitor).gte('created_at', since(10 * 60_000))
      : Promise.resolve({ count: 0 }),
    admin.from('link_form_responses').select('id', { count: 'exact', head: true }).eq('block_id', form.block.id).gte('created_at', since(3600_000)),
  ]);
  if ((mine.count ?? 0) >= PER_VISITOR || (all.count ?? 0) >= PER_FORM_HOUR) {
    return NextResponse.json({ error: 'This form is getting a lot of answers. Try again in a few minutes.' }, { status: 429 });
  }

  // Saved by the database, which checks the times and the limit again under
  // a lock per form, so parallel sends can't pass the limit (p308).
  const { data: saved, error } = await admin.rpc('link_form_respond', {
    p_workspace: form.page.workspace_id,
    p_page: form.page.id,
    p_block: form.block.id,
    p_answers: checked.answers,
    p_visitor: visit.visitor,
    p_country: visit.country,
    p_limit: form.gate.limit ?? null,
    p_opens: form.gate.opens ?? null,
    p_closes: form.gate.closes ?? null,
  });
  if (error) {
    console.error('[link/form]', error.message);
    return NextResponse.json({ error: 'That didn’t send. Try again in a moment.' }, { status: 500 });
  }
  if (saved === 'full') return closedReply({ state: 'full' });
  if (saved === 'soon' && form.gate.opens) return closedReply({ state: 'soon', opens: form.gate.opens });
  if (saved === 'closed' && form.gate.closes) return closedReply({ state: 'closed', closes: form.gate.closes });
  if (saved !== 'ok') return NextResponse.json({ error: CLOSED }, { status: 403 });
  return NextResponse.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
