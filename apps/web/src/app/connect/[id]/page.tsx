import { notFound } from 'next/navigation';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const LABELS: Record<string, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  tiktok: 'TikTok',
  x: 'X',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
};

interface PickedPage {
  id: string;
  name: string;
  access_token?: string;
  picture?: string;
  missing?: boolean;
  viaBusiness?: boolean;
}

export default async function ConnectSessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const admin = supabaseAdmin();
  const { data } = await admin
    .from('api_connect_sessions')
    .select('id, provider, status, brand_name, logo_url, expires_at, error, channel_id, pending_pages_secret_id')
    .eq('id', id)
    .maybeSingle();
  if (!data) notFound();
  const s = data as {
    id: string; provider: string; status: string; brand_name: string | null; logo_url: string | null;
    expires_at: string; error: string | null; channel_id: string | null;
    pending_pages_secret_id: string | null;
  };
  const expired = s.status === 'pending' && Date.parse(s.expires_at) < Date.now();
  if (expired) {
    await admin.from('api_connect_sessions').update({ status: 'expired' }).eq('id', s.id);
  }

  let pickerPages: PickedPage[] | null = null;
  let manualPageAvailable = false;
  let pickerError: string | null = null;
  if (!expired && s.status === 'pending' && s.pending_pages_secret_id) {
    const { data: raw } = await admin.rpc('vault_read_secret', {
      secret_id: s.pending_pages_secret_id,
    });
    try {
      const parsed = typeof raw === 'string' ? (JSON.parse(raw) as { pages?: PickedPage[]; user_token?: string }) : null;
      if (parsed && Array.isArray(parsed.pages)) {
        const list = parsed.pages.filter((p) => p && typeof p.id === 'string' && p.id);
        pickerPages = list.length ? list : null;
        manualPageAvailable = Boolean(parsed.user_token);
      }
    } catch {
      pickerPages = null;
    }
    if (!pickerPages && !manualPageAvailable) {
      pickerError = 'Could not load your Facebook Pages. Create a new connect session.';
    }
  }

  const fail = sp.error || s.error || pickerError || (expired ? 'This connect link expired. Ask for a new one.' : null);
  const brand = s.brand_name || 'Developer app';
  const providerLabel = LABELS[s.provider] ?? s.provider;

  return (
    <main className="flex min-h-screen items-center justify-center bg-bone p-5 text-ink">
      <div className="w-full max-w-md rounded-[28px] border border-line bg-card p-7 shadow-sm">
        <div className="flex items-center gap-3">
          {s.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={s.logo_url} alt="" className="h-10 w-10 rounded-xl object-cover" />
          ) : (
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent-soft text-sm font-bold text-ink">
              {brand.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold text-muted">Connect your account</p>
            <p className="truncate text-base font-bold text-ink">{brand}</p>
          </div>
        </div>

        {s.status === 'connected' ? (
          <div className="mt-6">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-ink">Connected</h1>
            <p className="mt-1 text-sm text-muted">
              Your {providerLabel} account is connected. You can return to {brand}.
            </p>
          </div>
        ) : pickerPages || manualPageAvailable ? (
          <div className="mt-6">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
              Choose a Facebook Page
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Select the Page {brand} should manage.
            </p>
            {sp.error || s.error ? (
              <p className="mt-3 rounded-xl border border-line bg-surface/60 px-3 py-2 text-xs leading-relaxed text-[#9F2F2D] dark:text-[#f2a8a8]">
                {sp.error || s.error}
              </p>
            ) : null}
            {pickerPages && pickerPages.length ? (
            <ul className="mt-4 space-y-2">
              {pickerPages.map((p) => {
                const usable = Boolean(p.access_token) && !p.missing;
                return (
                  <li key={p.id}>
                    <form method="post" action={`/api/connect/${s.id}/finish`}>
                      <input type="hidden" name="page_id" value={p.id} />
                      <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface/40 p-3">
                        {p.picture ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.picture} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
                        ) : (
                          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-bold text-ink">
                            {p.name.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-bold text-ink">{p.name}</p>
                          <p className="text-xs leading-relaxed text-muted">
                            {usable
                              ? p.viaBusiness
                                ? 'Business portfolio Page'
                                : 'Ready to connect'
                              : 'No content role. Ask a Page admin for a Create content role.'}
                          </p>
                        </div>
                        <button
                          type="submit"
                          disabled={!usable}
                          className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-ink px-4 text-xs font-bold text-paper transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Connect
                        </button>
                      </div>
                    </form>
                  </li>
                );
              })}
            </ul>
            ) : (
              <p className="mt-4 rounded-2xl border border-line bg-surface/40 p-3 text-xs leading-relaxed text-muted">
                Facebook did not list any Pages. If your Page is inside a Business Portfolio, paste its Page link or numeric ID below.
              </p>
            )}
            {manualPageAvailable ? (
              <form method="post" action={`/api/connect/${s.id}/finish`} className="mt-4 rounded-2xl border border-line bg-surface/40 p-3">
                <label className="block text-[11px] font-bold uppercase tracking-wide text-faint" htmlFor="manual-page-link">
                  Page not in the list?
                </label>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Paste the Facebook Page link or numeric Page ID. Your login needs Create content access on that Page.
                </p>
                <input
                  id="manual-page-link"
                  name="page_link"
                  required
                  placeholder="https://facebook.com/yourpage or 1234567890"
                  className="field mt-2 w-full"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="submit"
                  className="mt-2 inline-flex h-10 w-full items-center justify-center rounded-full bg-ink px-4 text-xs font-bold text-paper transition hover:opacity-90"
                >
                  Connect this Page
                </button>
              </form>
            ) : null}
            <p className="mt-3 text-center text-xs text-muted">
              Secured by Sosial. Only the connection token is stored.
            </p>
          </div>
        ) : fail ? (
          <div className="mt-6">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-ink">Could not connect</h1>
            <p className="mt-1 text-sm text-muted">{fail}</p>
          </div>
        ) : (
          <div className="mt-6">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
              Connect {providerLabel}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Authorize {brand} to connect your {providerLabel} account. You will return to {brand} after approval.
            </p>
            <a
              href={`/api/connect/${s.id}/start`}
              className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-full bg-ink px-5 text-sm font-bold text-paper transition hover:opacity-90"
            >
              Continue with {providerLabel}
            </a>
            <p className="mt-3 text-center text-xs text-muted">
              Secured by Sosial. Only the connection token is stored.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
