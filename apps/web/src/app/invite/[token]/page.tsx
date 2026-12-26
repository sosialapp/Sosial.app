import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { createClient } from '@/lib/supabase/server';
import { INVITE_ERROR_TEXT, isInviteToken, type InviteErrorCode } from '@/lib/invite';
import ThemeScope from '@/components/ThemeScope';

function Card({ title, body, action }: { title: string; body: string; action: ReactNode }) {
  return (
    <ThemeScope site>
    <main className="flex min-h-screen items-center justify-center bg-bone p-6 text-ink">
      <div className="card w-full max-w-sm p-6 text-center">
        <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center">
          <Image src="/bolt.png" alt="Sosial" width={44} height={44} />
        </div>
        <h1 className="font-display text-xl font-extrabold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
        <div className="mt-5">{action}</div>
      </div>
    </main>
    </ThemeScope>
  );
}

/** Team invite landing: signed-out users get the sign-in card (with a return
 *  trip); signed-in users hand off to the redeem route, which accepts the
 *  token, remembers the workspace in a cookie, and lands them in the team. */
export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ err?: string }>;
}) {
  const { token } = await params;
  const sp = await searchParams;

  if (!isInviteToken(token)) {
    return (
      <Card
        title="This invite link is broken"
        body="Ask your teammate to send a fresh invite. Links expire after 7 days."
        action={
          <Link href="/login" className="btn btn-ghost w-full">
            Go to sign in
          </Link>
        }
      />
    );
  }

  if (sp?.err === 'email') {
    // Signed in as another account (often the inviter's own browser): offer
    // to switch, then come straight back here to accept.
    const sb = await createClient();
    const {
      data: { user },
    } = await sb.auth.getUser();
    return (
      <Card
        title="This invite is for another email"
        body={`You are signed in as ${user?.email ?? 'another account'}. Sign out, then sign in (or create an account) with the email address the invite was sent to.`}
        action={
          <form action="/auth/signout" method="post">
            <input type="hidden" name="next" value={`/invite/${token}`} />
            <button type="submit" className="btn btn-primary w-full">
              Switch account
            </button>
          </form>
        }
      />
    );
  }

  if (sp?.err) {
    const code: InviteErrorCode = Object.hasOwn(INVITE_ERROR_TEXT, sp.err) ? (sp.err as InviteErrorCode) : 'failed';
    return (
      <Card
        title="Could not accept this invite"
        body={INVITE_ERROR_TEXT[code]}
        action={
          code === 'failed' || code === 'full' ? (
            <Link href={`/invite/${token}`} className="btn btn-primary w-full">
              Try again
            </Link>
          ) : (
            <Link href="/calendar" className="btn btn-ghost w-full">
              Go to Sosial
            </Link>
          )
        }
      />
    );
  }

  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();

  if (!user) {
    return (
      <Card
        title="You have been invited to Sosial"
        body="Use the email address the invite was sent to. You join the team as soon as you are in."
        action={
          <div className="space-y-2">
            <Link href={`/login?mode=up&next=${encodeURIComponent(`/invite/${token}`)}`} className="btn btn-primary w-full">
              Create account and join
            </Link>
            <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="btn btn-ghost w-full">
              I already have an account
            </Link>
          </div>
        }
      />
    );
  }

  redirect(`/api/invite/${token}`);
}
