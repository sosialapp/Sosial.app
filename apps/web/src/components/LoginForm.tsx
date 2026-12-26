'use client';

import Image from 'next/image';
import { PRIVACY_URL, TERMS_URL } from '@/lib/instance';

/** Sign-up asks for agreement only when this instance has terms or a privacy policy. */
const NEEDS_AGREE = Boolean(TERMS_URL || PRIVACY_URL);
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { LoaderCircle } from '@/components/icons';
import { BrandIcon } from '@/components/BrandIcon';
import { createClient } from '@/lib/supabase/client';
import { callbackUrl, safeNextPath, type SignupSource } from '@/lib/auth';
import { useT } from '@/lib/i18n/client';
import { authMessages } from '@/lib/i18n/auth';
import PasswordInput from '@/components/PasswordInput';
import Turnstile, { TURNSTILE_SITE_KEY } from '@/components/Turnstile';

/** How long a spinner may keep spinning if navigation never lands. */
const BUSY_WATCHDOG_MS = 20000;

/** Sign-up country from Cloudflare's header (/api/geo, no cookie involved);
 *  null when unknown or slow. Never delays the sign-up by more than 1.5s. */
async function signupCountry(): Promise<string | null> {
  try {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => ctl.abort(), 1500);
    const res = await fetch('/api/geo', { cache: 'no-store', signal: ctl.signal });
    window.clearTimeout(timer);
    const c = ((await res.json()) as { country?: string | null }).country;
    return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : null;
  } catch {
    return null;
  }
}

  function friendly(e: unknown, t: (key: string) => string): string {
    const m = String((e as { message?: string })?.message ?? e ?? '');
    if (/invalid login|invalid_credentials/i.test(m)) return t('errInvalid');
    if (/already registered|already exists|duplicate/i.test(m)) return t('errRegistered');
    if (/email not confirmed/i.test(m)) return t('errUnconfirmed');
    if (/fetch|network|failed/i.test(m)) return t('errNetwork');
    return m || t('errGeneric');
  }

/** Inline spinner used inside the submit buttons while the request is in flight. */
function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return <LoaderCircle className={`${className} animate-spin`} aria-hidden="true" />;
}

export default function LoginForm({
  externalError,
  next,
  initialMode,
  compact,
  confirmed,
  signupSource = 'app',
}: {
  externalError?: string | null;
  /** Post-login destination (e.g. an invite link), same-origin paths only. */
  next?: string | null;
  /** Starting tab when embedded (e.g. in the auth modal). */
  initialMode?: 'in' | 'up';
  /** Hide the brand header, the host (e.g. modal) provides its own. */
  compact?: boolean;
  /** Arrived from an inbox confirmation link started in the mobile app
   *  (/login?confirmed=1): the email is confirmed, the session is not here. */
  confirmed?: boolean;
  /** Where this sign-up form lives: the main app or its api. host. */
  signupSource?: SignupSource;
}) {
  const router = useRouter();
  const source: SignupSource = signupSource === 'api' ? 'api' : 'app';
  const t = useT(authMessages);
  const target = safeNextPath(next);
  const [mode, setMode] = useState<'in' | 'up' | 'forgot'>(initialMode === 'up' ? 'up' : 'in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(confirmed ? t('noteConfirmed') : null);
  // Bot traps for sign-up: a field people never see, and a form filled in
  // under 2 seconds. Either one gets the normal "check your inbox" note and
  // no request. Real enforcement is server-side (migration p156).
  const [trap, setTrap] = useState('');
  const shownAt = useRef(Date.now());
  const botEnabled = !!TURNSTILE_SITE_KEY;
  const [botToken, setBotToken] = useState<string | null>(null);
  const [botReset, setBotReset] = useState(0);

  function resetBot() {
    setBotToken(null);
    setBotReset((n) => n + 1);
  }

  /** Verify once, server-side. The token is single-use, so it is cleared. */
  async function verifyBot(): Promise<boolean> {
    if (!botEnabled) return true;
    if (!botToken) {
      setErr(t('errBot'));
      return false;
    }
    try {
      const r = await fetch('/api/auth/turnstile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: botToken }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean };
      if (!r.ok || !j.ok) throw new Error('bot');
      setBotToken(null);
      return true;
    } catch {
      setErr(t('errBot'));
      resetBot();
      return false;
    }
  }

  function switchMode(next: 'in' | 'up' | 'forgot') {
    setMode(next);
    setConfirm('');
    setPassword('');
    setAgree(false);
    setErr(null);
    setNote(null);
    setBotToken(null);
  }

  function stopBusy() {
    setBusy(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setNote(null);

    if (mode === 'up' && password !== confirm) {
      setErr(t('errMismatch'));
      return;
    }

    if (mode === 'up' && NEEDS_AGREE && !agree) {
      setErr(t('errAgree'));
      return;
    }

    setBusy(true);
    try {
      const sb = createClient();
      if (mode === 'forgot') {
        // The inbox link routes through /auth/callback (code-for-session,
        // same as signup confirmation), which then lands on /auth/reset
        // with a session so the new password can be saved.
        const redirectTo = callbackUrl(window.location.origin);
        const { error } = await sb.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${redirectTo}?next=${encodeURIComponent('/auth/reset')}`,
        });
        if (error) throw error;
        setNote(t('forgotNote'));
        stopBusy();
        return;
      }
      if (mode === 'up') {
        if (trap || Date.now() - shownAt.current < 2000) {
          setNote(t('noteConfirm'));
          stopBusy();
          return;
        }
        if (!(await verifyBot())) {
          stopBusy();
          return;
        }
        // emailRedirectTo routes the inbox "Confirm email address" link
        // through /auth/callback, which swaps the code for a session and
        // drops the user straight into the app (not a dead landing page).
        const redirectTo = callbackUrl(window.location.origin);
        const country = await signupCountry();
        const { data, error } = await sb.auth.signUp({
          email: email.trim(),
          password,
          options: {
            // Keeps where the visitor was headed (e.g. /trial/start from a
            // trial button); /auth/callback sends a plain /dashboard to /start.
            emailRedirectTo: `${redirectTo}?next=${encodeURIComponent(target)}&mode=confirm`,
            // signup_country: copied onto the profile by migration p155.
            data: country ? { signup_country: country } : {},
          },
        });
        if (error) throw error;
        if (!data.session) {
          // Email confirmation is on, there is no dashboard to travel to yet.
          setNote(t('noteConfirm'));
          stopBusy();
          return;
        }
        // Signed straight in: a new account picks its channels first,
        // unless it was headed somewhere specific (an invite link).
        if (target === '/dashboard') {
          router.replace('/start');
          router.refresh();
          window.setTimeout(stopBusy, BUSY_WATCHDOG_MS);
          return;
        }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      }
      // Deliberately keep `busy` set: the button keeps buffering until the
      // dashboard actually renders, not just until the request resolves.
      router.replace(target);
      router.refresh();
      window.setTimeout(stopBusy, BUSY_WATCHDOG_MS);
    } catch (e) {
      setErr(friendly(e, t));
      if (botEnabled) resetBot();
      stopBusy();
    }
  }

  async function google() {
    setErr(null);
    setBusy(true);
    try {
      if (!(await verifyBot())) {
        stopBusy();
        return;
      }
      const sb = createClient();
      const redirectTo = callbackUrl(window.location.origin);
      const oauthParams = new URLSearchParams();
      if (target !== '/dashboard') oauthParams.set('next', target);
      oauthParams.set('source', source);
      const oauthRedirect = `${redirectTo}?${oauthParams.toString()}`;
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: oauthRedirect,
          // Always show Google's account chooser, so someone signed in to one Google
          // account in this browser can pick another instead of being signed in silently.
          queryParams: { prompt: 'select_account' },
        },
      });
      if (error) throw error;
      window.setTimeout(stopBusy, BUSY_WATCHDOG_MS);
    } catch (e) {
      setErr(friendly(e, t));
      if (botEnabled) resetBot();
      stopBusy();
    }
  }

  const signingUp = mode === 'up';
  const forgotMode = mode === 'forgot';

  return (
    <div className="w-full max-w-sm">
      {!compact && (
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center">
            <Image src="/bolt.png" alt="Sosial" width={44} height={44} />
          </div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight">Sosial</h1>
          <p className="mt-1 text-sm text-muted">{t('titleTag')}</p>
        </div>
      )}

      <div className={`relative ${compact ? '' : 'card p-6'}`}>
        <p className="eyebrow mb-4">{forgotMode ? t('forgotEyebrow') : signingUp ? t('eyebrowUp') : t('eyebrowIn')}</p>

        <form onSubmit={submit} className="space-y-3">
          <input
            type="text"
            name="company_website"
            value={trap}
            onChange={(e) => setTrap(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="absolute -left-[9999px] h-px w-px opacity-0"
          />
          <input
            className="field"
            type="email"
            required
            autoComplete="email"
            placeholder={t('emailPh')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {!forgotMode && (
            <PasswordInput
              className="field"
              required
              minLength={6}
              autoComplete={signingUp ? 'new-password' : 'current-password'}
              placeholder={signingUp ? t('pwUpPh') : t('pwPh')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
          {signingUp && (
            <PasswordInput
              className="field"
              required
              minLength={6}
              autoComplete="new-password"
              placeholder={t('pwConfirmPh')}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          )}

          {signingUp && botEnabled ? (
            <div className="flex justify-center pt-1">
              <Turnstile onToken={setBotToken} resetKey={botReset} theme="dark" />
            </div>
          ) : null}

          <button className="btn btn-primary w-full" disabled={busy} type="submit" aria-busy={busy}>
            {busy && <Spinner />}
            {forgotMode ? t('forgotSubmit') : signingUp ? t('submitUp') : t('submitIn')}
          </button>

          {!forgotMode && !signingUp && (
            <p className="text-right">
              <button
                type="button"
                className="text-xs font-semibold text-accent underline-offset-2 hover:underline"
                onClick={() => switchMode('forgot')}
              >
                {t('pwForgot')}
              </button>
            </p>
          )}

          {signingUp && NEEDS_AGREE && (
            <div className="space-y-2 pt-1">
              <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-muted">
                <input
                  type="checkbox"
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                />
                <span>
                  {t('agreePre')}{' '}
                  {TERMS_URL ? (
                    <a href={TERMS_URL} target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-ink">
                      {t('termsLink')}
                    </a>
                  ) : null}
                  {TERMS_URL && PRIVACY_URL ? <> {t('agreeMid')} </> : null}
                  {PRIVACY_URL ? (
                    <a href={PRIVACY_URL} target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-ink">
                      {t('privacyLink')}
                    </a>
                  ) : null}
                  .
                </span>
              </label>
            </div>
          )}
        </form>

        {!forgotMode && (
          <>
            <div className="my-4 flex items-center gap-3 text-xs text-faint">
              <span className="h-px flex-1 bg-line" />
              {t('or')}
              <span className="h-px flex-1 bg-line" />
            </div>

            {!signingUp && botEnabled ? (
              <div className="mb-3 flex justify-center">
                <Turnstile onToken={setBotToken} resetKey={botReset} theme="dark" />
              </div>
            ) : null}

            <button className="btn btn-ghost w-full" onClick={google} disabled={busy} type="button" aria-busy={busy}>
              {busy ? <Spinner /> : <BrandIcon provider="google" badge={false} className="h-[18px] w-[18px]" />}
              {t('googleBtn')}
            </button>
          </>
        )}

        {(err || externalError) && (
          <p className="mt-4 text-sm text-[#9F2F2D] dark:text-[#F2A8A8]">{err ?? externalError}</p>
        )}
        {note && <p className="mt-4 text-sm text-[#346538] dark:text-[#8FD0A0]">{note}</p>}

        <p className="mt-4 text-center text-xs text-muted">
          {forgotMode ? (
            <button
              type="button"
              className="font-semibold text-accent underline-offset-2 hover:underline"
              onClick={() => switchMode('in')}
            >
              {t('backToSignIn')}
            </button>
          ) : (
            <>
              {signingUp ? t('switchPreUp') : t('switchPreIn')}{' '}
              <button
                type="button"
                className="font-semibold text-accent underline-offset-2 hover:underline"
                onClick={() => switchMode(signingUp ? 'in' : 'up')}
              >
                {signingUp ? t('switchIn') : t('switchUp')}
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
