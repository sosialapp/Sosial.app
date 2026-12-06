'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { uploadBlogMedia } from '@/lib/mediaUpload';
import { PopupCard } from '@/components/AnnouncementPopup';

/**
 * Owner console: create a dashboard popup. Live preview on the right is the
 * exact card users get. Media goes to the public blog-media host (admin-only
 * upload); the row is written through RLS (is_app_admin()).
 */

const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

/** yyyy-mm-ddThh:mm in local time, for <input type="datetime-local">. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function PopupComposer() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaUrl, setCtaUrl] = useState('');
  const [startNow, setStartNow] = useState(true);
  const [startAt, setStartAt] = useState(localInput(new Date(Date.now() + 60 * 60_000)));
  const [endAt, setEndAt] = useState(localInput(new Date(Date.now() + 7 * 86_400_000)));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  const kind: 'image' | 'video' | null = file ? (file.type.startsWith('video/') ? 'video' : 'image') : null;

  const problem = (): string | null => {
    if (!title.trim()) return 'Add a title.';
    if (title.trim().length > 120) return 'Title: 120 characters at most.';
    if (body.length > 1000) return 'Message: 1,000 characters at most.';
    if (file && !/^(image|video)\//.test(file.type)) return 'Media must be an image or a video.';
    if (file && file.size > MAX_MEDIA_BYTES) return 'Media: 25 MB at most.';
    if (!!ctaLabel.trim() !== !!ctaUrl.trim()) return 'A button needs both a label and a link.';
    if (ctaUrl.trim() && !/^(https:\/\/|\/)/.test(ctaUrl.trim())) return 'Button link must start with https:// or / (a page on Sosial).';
    if (ctaLabel.trim().length > 40) return 'Button label: 40 characters at most.';
    const start = startNow ? Date.now() : Date.parse(startAt);
    const end = Date.parse(endAt);
    if (!startNow && Number.isNaN(start)) return 'Pick a start time.';
    if (Number.isNaN(end)) return 'Pick an end time.';
    if (end <= start) return 'The end must be after the start.';
    if (end <= Date.now()) return 'The end is already in the past.';
    return null;
  };

  const publish = async () => {
    const p = problem();
    if (p) return setMsg({ text: p, bad: true });
    setBusy(true);
    setMsg(null);
    try {
      const sb = createClient();
      const media_url = file ? await uploadBlogMedia(sb, 'popups', file) : null;
      const {
        data: { user },
      } = await sb.auth.getUser();
      const { error } = await sb.from('web_popups').insert({
        title: title.trim(),
        body: body.trim(),
        media_url,
        media_kind: media_url ? kind : null,
        cta_label: ctaLabel.trim() || null,
        cta_url: ctaUrl.trim() || null,
        starts_at: startNow ? new Date().toISOString() : new Date(startAt).toISOString(),
        ends_at: new Date(endAt).toISOString(),
        created_by: user?.id ?? null,
      });
      if (error) throw new Error(error.message);
      setTitle('');
      setBody('');
      setFile(null);
      setCtaLabel('');
      setCtaUrl('');
      setMsg({ text: startNow ? 'Live. Each user sees it once, the next time they open the dashboard.' : 'Scheduled.' });
      router.refresh();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : 'Could not save the popup.', bad: true });
    } finally {
      setBusy(false);
    }
  };

  const field = 'field';
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,440px)]">
      <div className="card space-y-4 p-5">
        <label className="block">
          <span className="text-sm font-bold">Title</span>
          <input className={`${field} mt-1`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="New: Google Play app is live" />
        </label>
        <label className="block">
          <span className="text-sm font-bold">Message</span>
          <textarea className={`${field} mt-1 min-h-[110px]`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} placeholder="What's new and why it matters, in a few lines." />
        </label>
        <label className="block">
          <span className="text-sm font-bold">Image or video (optional)</span>
          <input
            type="file"
            accept="image/*,video/mp4,video/webm,video/quicktime"
            className="mt-1 block w-full text-sm"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          {file ? (
            <button type="button" onClick={() => setFile(null)} className="mt-1 text-xs font-bold text-muted underline">
              Remove media
            </button>
          ) : null}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-bold">Button label (optional)</span>
            <input className={`${field} mt-1`} value={ctaLabel} onChange={(e) => setCtaLabel(e.target.value)} maxLength={40} placeholder="Get the app" />
          </label>
          <label className="block">
            <span className="text-sm font-bold">Button link</span>
            <input className={`${field} mt-1`} value={ctaUrl} onChange={(e) => setCtaUrl(e.target.value)} placeholder="https://… or /billing" />
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="text-sm font-bold">Starts</span>
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} /> Now
            </label>
            {!startNow ? (
              <input type="datetime-local" className={`${field} mt-1`} value={startAt} onChange={(e) => setStartAt(e.target.value)} />
            ) : null}
          </div>
          <label className="block">
            <span className="text-sm font-bold">Ends</span>
            <input type="datetime-local" className={`${field} mt-1`} value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </label>
        </div>
        {msg ? <p className={`text-sm font-bold ${msg.bad ? 'text-[#9F2F2D]' : 'text-[#346538]'}`}>{msg.text}</p> : null}
        <button type="button" onClick={() => void publish()} disabled={busy} className="btn btn-primary w-full justify-center sm:w-auto">
          {busy ? 'Saving…' : startNow ? 'Publish popup' : 'Schedule popup'}
        </button>
        <p className="text-xs text-muted">Each signed-in user sees it once on the web dashboard while it is live. Closing it ends it for them.</p>
      </div>
      <div>
        <p className="eyebrow mb-2">Preview</p>
        <div className="grid place-items-center rounded-3xl bg-black/50 p-4">
          <PopupCard
            popup={{
              title: title.trim() || 'Your title',
              body: body.trim(),
              media_url: previewUrl,
              media_kind: kind,
              cta_label: ctaLabel.trim() || null,
              cta_url: ctaUrl.trim() || null,
            }}
            onClose={() => {}}
          />
        </div>
      </div>
    </div>
  );
}
