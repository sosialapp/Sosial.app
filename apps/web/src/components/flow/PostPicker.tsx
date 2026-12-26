'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { MAX_CHOSEN_POSTS } from '@/lib/autoReply';
import { flowMessages } from '@/lib/i18n/flow';
import { channelPostMessages } from '@/lib/i18n/channelPosts';
import { useLocale, useT } from '@/lib/i18n/client';

interface PickPost {
  external_id: string;
  body: string | null;
  thumbnail: string | null;
  posted_at: string | null;
}

/** Tick the posts a flow answers on: the channel's newest 50. */
export default function PostPicker({ channelId, value, disabled, onChange }: { channelId: string; value: string[]; disabled?: boolean; onChange: (ids: string[]) => void }) {
  const t = useT(flowMessages);
  const tp = useT(channelPostMessages);
  const locale = useLocale();
  const sb = useMemo(() => createClient(), []);
  const [posts, setPosts] = useState<PickPost[] | null>(null);
  const [reading, setReading] = useState(false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const { data } = await sb
        .from('channel_posts')
        .select('external_id, body, thumbnail, posted_at')
        .eq('channel_id', channelId)
        .is('deleted_at', null)
        .order('posted_at', { ascending: false, nullsFirst: false })
        .limit(50);
      if (alive) setPosts((data ?? []) as PickPost[]);
      return data?.length ?? 0;
    };
    void (async () => {
      const had = await load();
      const { data: sync } = await sb.from('channel_post_syncs').select('synced_at').eq('channel_id', channelId).maybeSingle();
      const fresh = !!sync?.synced_at && Date.now() - Date.parse(String(sync.synced_at)) < 10 * 60_000;
      if (!alive || (had && fresh && !asked)) return;
      // Never read, or old: ask the worker for the newest posts and look again.
      setReading(true);
      const { error } = await sb.rpc('request_channel_posts_sync', { p_channel: channelId });
      let tries = 0;
      const again = async () => {
        if (!alive) return;
        await load();
        const { data: now } = await sb.from('channel_post_syncs').select('synced_at').eq('channel_id', channelId).maybeSingle();
        tries += 1;
        const read = now?.synced_at && now.synced_at !== sync?.synced_at;
        if (read || tries >= 8) {
          if (alive) setReading(false);
          return;
        }
        timer = setTimeout(() => void again(), 2500);
      };
      if (error) setReading(false);
      else timer = setTimeout(() => void again(), 2000);
    })();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [channelId, sb, asked]);

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id].slice(-MAX_CHOSEN_POSTS));
  const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(iso)) : '');

  if (posts === null || (!posts.length && reading)) {
    return <p role="status" className="py-4 text-[13px] text-muted">{t('loadingPosts')}…</p>;
  }
  return (
    <div>
      {posts.length ? (
        <ul className="-mx-1 max-h-64 space-y-0.5 overflow-y-auto overscroll-contain">
          {posts.map((p) => {
            const on = value.includes(p.external_id);
            return (
              <li key={p.external_id}>
                <button type="button" role="checkbox" aria-checked={on} disabled={disabled} onClick={() => toggle(p.external_id)} className="flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-surface">
                  <Thumb src={p.thumbnail} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-ink">{p.body || t('noCaption')}</span>
                    <span className="block text-xs text-muted">{day(p.posted_at)}</span>
                  </span>
                  <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${on ? 'border-accent bg-accent text-on-accent' : 'border-faint'}`}>
                    {on ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-3 text-[13px] text-muted">{t('noPosts')}</p>
      )}
      <button type="button" className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-muted hover:text-ink" disabled={reading} onClick={() => setAsked((n) => n + 1)}>
        <RefreshCw className={`h-3.5 w-3.5 ${reading ? 'animate-spin' : ''}`} aria-hidden="true" />
        {reading ? tp('refreshing') : tp('refresh')}
      </button>
    </div>
  );
}

/** The network's picture; those addresses expire, so a dead one becomes a blank tile. */
function Thumb({ src }: { src: string | null }) {
  const [dead, setDead] = useState(false);
  return src && !dead ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" loading="lazy" onError={() => setDead(true)} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
  ) : (
    <span className="h-10 w-10 shrink-0 rounded-lg bg-surface" aria-hidden="true" />
  );
}
