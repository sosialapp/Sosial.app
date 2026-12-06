import type { Metadata } from 'next';
import Link from 'next/link';
import ThemeScope from '@/components/ThemeScope';
import { PRIVACY_URL, SUPPORT_EMAIL } from '@/lib/instance';

export const metadata: Metadata = {
  title: 'Delete your data',
  description: 'How to delete your account and everything in it.',
};

/**
 * Public data-deletion instructions. Meta's app dashboard asks for this URL
 * (Data Deletion Request), and meta-data-deletion sends people here.
 */
export default function DeleteDataPage() {
  return (
    <ThemeScope className="min-h-screen bg-bone text-ink">
      <article className="mx-auto max-w-2xl px-4 py-16">
        <p className="eyebrow">Privacy</p>
        <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight">Delete your data</h1>
        <p className="mt-4 text-base leading-relaxed text-muted">You own your content. You can delete it at any time.</p>

        <h2 className="mt-10 font-display text-lg font-extrabold tracking-tight">Delete it yourself</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Sign in, open{' '}
          <Link href="/profile" className="font-bold text-ink underline underline-offset-2">
            Profile settings
          </Link>
          , choose <strong>Delete my data</strong> and confirm. Your account, workspaces, posts, media, connected channels and
          their tokens are erased right away and you are signed out.
        </p>

        <h2 className="mt-8 font-display text-lg font-extrabold tracking-tight">What gets removed</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
          <li>Your workspaces, posts, drafts, ideas and scheduled queue.</li>
          <li>Connected social accounts and their stored tokens.</li>
          <li>Uploaded media and generated images.</li>
          <li>Your profile details and notification settings.</li>
        </ul>

        {SUPPORT_EMAIL ? (
          <>
            <h2 className="mt-8 font-display text-lg font-extrabold tracking-tight">Prefer email?</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Write to{' '}
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Data deletion request')}`}
                className="font-bold text-ink underline underline-offset-2"
              >
                {SUPPORT_EMAIL}
              </a>{' '}
              from your account email with the subject “Data deletion request”.
            </p>
          </>
        ) : null}

        {PRIVACY_URL ? (
          <p className="mt-10 text-sm text-muted">
            More in the{' '}
            <a href={PRIVACY_URL} className="font-bold text-ink underline underline-offset-2">
              privacy policy
            </a>
            .
          </p>
        ) : null}
      </article>
    </ThemeScope>
  );
}
