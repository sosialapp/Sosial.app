import LoginForm from '@/components/LoginForm';
import ThemeScope from '@/components/ThemeScope';
import ThemeToggle from '@/components/ThemeToggle';
import LanguageSwitcher from '@/components/site/LanguageSwitcher';
import { oauthErrorMessage } from '@/lib/auth';
import { appMessages } from '@/lib/i18n/app';
import { translator } from '@/lib/i18n/locales';
import { getLocale } from '@/lib/i18n/server';
import { hasSupabaseEnv } from '@/lib/supabase/server';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; confirmed?: string; mode?: string }>;
}) {
  const { error, next, confirmed, mode } = await searchParams;
  const locale = await getLocale();
  // ?mode=up opens Create account (the trial buttons send new visitors here).
  return (
    <ThemeScope site>
      <main className="relative flex min-h-screen items-center justify-center bg-bone p-6 text-ink">
      <div className="absolute right-4 top-4 flex items-center gap-1">
        <ThemeToggle quiet />
        <LanguageSwitcher locale={locale} label={translator(appMessages, locale)('asLangRow')} />
      </div>
      {hasSupabaseEnv() ? (
        <LoginForm externalError={oauthErrorMessage(error)} next={next} confirmed={confirmed === '1'} initialMode={mode === 'up' ? 'up' : 'in'} />
      ) : (
        <div className="card max-w-md p-6">
          <p className="eyebrow mb-3">Setup needed</p>
          <h1 className="font-display text-xl font-extrabold">Connect the backend first</h1>
          <p className="mt-2 text-sm text-soft">
            Add the same Supabase project the mobile app uses to{' '}
            <code className="rounded bg-surface px-1.5 py-0.5 text-xs">apps/web/.env.local</code>:
          </p>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-[#191512] p-3 text-xs text-white">
            {`NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
NEXT_PUBLIC_SITE_URL=http://localhost:3000`}
          </pre>
          <p className="mt-3 text-xs text-muted">Then restart the dev server.</p>
        </div>
      )}
      </main>
    </ThemeScope>
  );
}
