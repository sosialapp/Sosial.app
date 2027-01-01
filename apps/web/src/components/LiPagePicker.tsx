'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invokeStock } from '@/lib/cloudSources';

interface Page {
  id: string;
  name: string;
  logo: string;
}

/**
 * The person behind the login. With a Page picked, display_name is the Page's
 * name and the person's own name is kept in metadata.liPersonName (p321).
 */
export function liPersonName(displayName: string | null | undefined, md: Record<string, unknown>): string {
  if (typeof md.liPersonName === 'string' && md.liPersonName) return md.liPersonName;
  return md.liOrgId && displayName === md.liOrgName ? '' : (displayName ?? '');
}

/**
 * Who a LinkedIn account posts as: the member, or a Company Page they admin.
 * The pick lives on the channel's metadata (liOrgId, read by the worker). The
 * browser can't read the Vault token, so listing/saving goes through the
 * `li-pages` edge function.
 */
export default function LiPagePicker({
  workspaceId,
  channelId,
  personName,
  currentOrgId,
  currentOrgName,
  canManage,
}: {
  workspaceId: string;
  channelId: string;
  personName: string;
  currentOrgId?: string;
  currentOrgName?: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pages, setPages] = useState<Page[] | null>(null);
  const [selected, setSelected] = useState(currentOrgId ?? '');
  const [saved, setSaved] = useState(currentOrgId ? (currentOrgName ?? '') : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const j = await invokeStock('li-pages', { workspace_id: workspaceId, action: 'list', channel_id: channelId });
        if (alive) setPages(Array.isArray(j?.pages) ? (j.pages as Page[]) : []);
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : 'Could not read your LinkedIn Pages.');
      }
    })();
    return () => {
      alive = false;
    };
  }, [workspaceId, channelId]);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const page = choices.find((p) => p.id === selected);
      await invokeStock('li-pages', {
        workspace_id: workspaceId,
        action: 'set',
        channel_id: channelId,
        org_id: page?.id ?? '',
        org_name: page?.name ?? '',
        org_logo: page?.logo ?? '',
      });
      setSaved(page?.name ?? '');
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save the Page.');
    } finally {
      setBusy(false);
    }
  };

  // The saved Page stays on the list even when LinkedIn doesn't return it;
  // without it the box showed the person's name instead.
  const choices =
    pages && currentOrgId && !pages.some((p) => p.id === currentOrgId)
      ? [{ id: currentOrgId, name: currentOrgName || saved || 'LinkedIn Page', logo: '' }, ...pages]
      : (pages ?? []);

  const who = (personName || 'yourself').replace(/^@/, '');

  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-paper px-3 py-2.5">
      <p className="text-xs font-bold">Post as</p>
      <p className="-mt-1 text-[11px] text-muted">Publish as yourself, or as a Company Page you manage.</p>
      {err ? (
        <p className="text-[11px] font-bold text-[#9F2F2D] dark:text-[#f2a8a8]">{err}</p>
      ) : pages === null ? (
        <p className="text-[11px] text-faint">Loading your Pages…</p>
      ) : (
        <div className="flex items-center gap-2">
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={!canManage || busy}
            className="field min-w-0 flex-1 !py-1.5 !text-xs"
          >
            <option value="">{who} (personal profile)</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!canManage || busy || selected === (currentOrgId ?? '')}
            className="btn btn-primary shrink-0 !px-3.5 !py-1.5 !text-xs"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
      {!err && pages !== null && choices.length === 0 ? (
        <p className="text-[11px] text-muted">No Company Pages found where you are an admin, so posts go to your profile.</p>
      ) : null}
      {!err ? (
        <p className="text-[11px] font-bold text-muted">
          {saved ? `Posts publish to the “${saved}” Page.` : `Posts publish to ${who}’s profile.`}
        </p>
      ) : null}
      {!canManage ? <p className="text-[11px] text-faint">Only owners and admins can change this.</p> : null}
    </div>
  );
}
