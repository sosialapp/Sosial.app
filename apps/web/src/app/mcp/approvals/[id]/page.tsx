import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import ThemeScope from '@/components/ThemeScope';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Approval = {
  id: string;
  workspace_id: string;
  tool: string;
  summary: string;
  status: 'pending' | 'approved' | 'denied';
  expires_at: string;
  created_at: string;
  approved_at: string | null;
};

function Frame({ children }: { children: ReactNode }) {
  return (
    <ThemeScope>
      <main className="flex min-h-screen items-center justify-center bg-bone p-6 text-ink">
        <div className="card w-full max-w-md p-6">
          <div className="mb-4 flex items-center gap-2">
            <Image src="/bolt.png" alt="Sosial" width={28} height={28} />
            <span className="eyebrow">Sosial · AI approval</span>
          </div>
          {children}
        </div>
      </main>
    </ThemeScope>
  );
}

function Message({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <Frame>
      <h1 className="font-display text-xl font-extrabold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </Frame>
  );
}

/** The signed-in user pressing Approve or Deny. Runs as a server action so the
 *  decision is tied to a real Sosial session, never to the AI client. */
async function decide(formData: FormData) {
  'use server';
  const id = String(formData.get('id') ?? '');
  if (!UUID.test(id)) redirect('/mcp/approvals/invalid');
  // The choice travels in a hidden field: the clicked button's own
  // name/value did not always reach the action, and a missing value used to
  // be saved as a deny. Anything but the two words changes nothing.
  const choice = String(formData.get('choice') ?? '');
  if (choice !== 'approve' && choice !== 'deny') redirect(`/mcp/approvals/${id}`);

  const admin = supabaseAdmin();
  const { data } = await admin
    .from('mcp_confirmations')
    .select('id, workspace_id, status')
    .eq('id', id)
    .maybeSingle();
  const row = data as { id: string; workspace_id: string; status: string } | null;
  if (!row) redirect(`/mcp/approvals/${id}`);

  const sb = await createClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/mcp/approvals/${id}`)}`);

  // Only an active member of the workspace can decide. Owners, admins and
  // members can all publish in the app, so they can all approve here.
  const { data: mem } = await admin
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', row.workspace_id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();
  if (!mem) redirect(`/mcp/approvals/${id}`);

  const decision = choice === 'approve' ? 'approved' : 'denied';
  await admin
    .from('mcp_confirmations')
    .update({
      status: decision,
      approved_by: user.id,
      approved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'pending');

  redirect(`/mcp/approvals/${id}`);
}

function fmt(iso: string) {
  return new Date(iso).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }) + ' UTC';
}

function toolLabel(tool: string) {
  return tool.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export default async function ApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  if (!UUID.test(id)) {
    return (
      <Message
        title="This approval link is broken"
        body="Ask the AI app to try the action again so it can create a fresh approval request."
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to Sosial
          </Link>
        }
      />
    );
  }

  const admin = supabaseAdmin();
  const { data } = await admin
    .from('mcp_confirmations')
    .select('id, workspace_id, tool, summary, status, expires_at, created_at, approved_at')
    .eq('id', id)
    .maybeSingle();
  const row = data as Approval | null;

  if (!row) {
    return (
      <Message
        title="This approval is already used or gone"
        body="Approvals are single-use and expire. Ask the AI app to try again if you still want the action."
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to Sosial
          </Link>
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
      <Message
        title="Sign in to approve this action"
        body="An AI app connected to Sosial is waiting for your decision. Sign in with the account that belongs to this workspace, then come back to this page."
        action={
          <Link
            href={`/login?next=${encodeURIComponent(`/mcp/approvals/${id}`)}`}
            className="btn btn-primary w-full"
          >
            Sign in and continue
          </Link>
        }
      />
    );
  }

  const { data: mem } = await admin
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', row.workspace_id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();

  if (!mem) {
    return (
      <Message
        title="You do not have access to this workspace"
        body="Ask a member of the workspace that connected the AI app to open this link, or ask them to do the action in Sosial."
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to your workspace
          </Link>
        }
      />
    );
  }

  if (row.status === 'approved') {
    return (
      <Message
        title="Approved"
        body="Return to your AI app and tell it to continue. This approval runs once, for exactly the action you saw, and cannot be reused."
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to Sosial
          </Link>
        }
      />
    );
  }

  if (row.status === 'denied') {
    return (
      <Message
        title="Denied"
        body="The AI app will be told that you did not approve this action. Nothing was posted or deleted."
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to Sosial
          </Link>
        }
      />
    );
  }

  if (Date.parse(row.expires_at) < Date.now()) {
    return (
      <Message
        title="This approval expired"
        body={`Approval links last 10 minutes. Ask the AI app to try again if you still want this action. (Expired ${fmt(row.expires_at)}.)`}
        action={
          <Link href="/calendar" className="btn btn-ghost w-full">
            Go to Sosial
          </Link>
        }
      />
    );
  }

  const { data: ws } = await admin
    .from('workspaces')
    .select('name')
    .eq('id', row.workspace_id)
    .maybeSingle();
  const workspaceName = (ws as { name?: string | null } | null)?.name ?? 'this workspace';

  return (
    <Frame>
      <h1 className="font-display text-xl font-extrabold tracking-tight">Approve this action?</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        An AI app connected to <strong className="text-ink">{workspaceName}</strong> wants to run{' '}
        <strong className="text-ink">{toolLabel(row.tool)}</strong>.
      </p>

      <div className="mt-4 whitespace-pre-wrap rounded-xl border border-line bg-paper-dim p-3 text-sm leading-relaxed">
        {row.summary || 'No summary was provided.'}
      </div>

      <p className="mt-3 text-xs leading-relaxed text-muted">
        Only approve if you asked for this. It runs once, for exactly this content and these channels,
        and this link stops working after you choose. Expires {fmt(row.expires_at)}.
      </p>

      <div className="mt-5 flex gap-2">
        <form action={decide} className="flex-1">
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="choice" value="approve" />
          <button type="submit" className="btn btn-primary w-full">
            Approve
          </button>
        </form>
        <form action={decide} className="flex-1">
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="choice" value="deny" />
          <button type="submit" className="btn btn-ghost w-full">
            Deny
          </button>
        </form>
      </div>
    </Frame>
  );
}
