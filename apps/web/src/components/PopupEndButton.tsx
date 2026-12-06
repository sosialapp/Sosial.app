'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/** Ends a live popup now (a scheduled one that hasn't started is removed). */
export default function PopupEndButton({ id, scheduled }: { id: string; scheduled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const end = async () => {
    if (busy) return;
    setBusy(true);
    const sb = createClient();
    const { error } = scheduled
      ? await sb.from('web_popups').delete().eq('id', id)
      : await sb.from('web_popups').update({ ends_at: new Date().toISOString() }).eq('id', id);
    setBusy(false);
    if (error) {
      window.alert(`Could not end it: ${error.message}`);
      return;
    }
    router.refresh();
  };
  return (
    <button type="button" onClick={() => void end()} disabled={busy} className="btn btn-ghost btn-sm">
      {busy ? '…' : scheduled ? 'Cancel' : 'End now'}
    </button>
  );
}
