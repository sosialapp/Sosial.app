'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { providerLabel, type ProviderId } from '@/components/ConnectPanel';
import { ArrowRight, CalendarClock, Check, ImagePlus, Loader2, RefreshCw, Send, Sparkles, X } from '@/components/icons';
import TikTokOptions, { EMPTY_TIKTOK_CHOICE, type TikTokChoice } from '@/components/TikTokOptions';
import { generateSocial, withHashtags } from '@/lib/ai';
import type { FirstPostKind } from '@/lib/connectEvents';
import {
  FIRST_POST_SKIP_COOKIE,
  firstPostRoute,
  needsMedia,
  needsVideo,
  pickVariant,
  tomorrowAt,
  tooLongFor,
} from '@/lib/firstPost';
import { setHubHandoff } from '@/lib/hubHandoff';
import { fill } from '@/lib/i18n/locales';
import { useMessages } from '@/lib/i18n/client';
import { validateUpload } from '@/lib/mediaLimits';
import { createPost, mediaBlock } from '@/lib/posts';
import YoutubeOptions from '@/components/YoutubeOptions';
import { EMPTY_YOUTUBE_CHOICE, youtubeTargetOptions, type YoutubeChoice } from '@/lib/youtubePost';
import { clearSetupPicks } from '@/lib/setupPicks';
import { createClient } from '@/lib/supabase/client';
import { isTikTokProvider, tiktokChoiceProblem, tiktokTargetOptions } from '@/lib/ttChoice';
import type { ConnectedChannel, WorkspaceInfo } from '@/lib/types';

/** Hour the "tomorrow" button schedules for, in the user's own time zone. */
const TOMORROW_HOUR = 9;
/** What one AI draft costs (generate-captions: post and adapt are 2). */
const AI_COST = 2;

const IDEAS = ['fpIdeaIntro', 'fpIdeaProduct', 'fpIdeaTip', 'fpIdeaBehind'] as const;

type Done = { mode: 'now' | 'schedule'; when: string; approval: boolean };

/** Funnel (p327). Best effort, never delays the user, never the post's text. */
function logStep(kind: FirstPostKind, workspaceId: string, detail: string | null) {
  try {
    void Promise.resolve(
      createClient().rpc('log_connect_event', {
        p_provider: 'first_post',
        p_kind: kind,
        p_detail: detail ? detail.slice(0, 300) : null,
        p_workspace_id: workspaceId,
        p_client: 'web',
      }),
    ).catch(() => {});
  } catch {
    /* analytics only */
  }
}

export default function FirstPost({
  workspaceId,
  userId,
  role,
  channels,
  locale,
  copy,
  justConnected,
}: {
  workspaceId: string;
  userId: string;
  role: WorkspaceInfo['role'];
  channels: ConnectedChannel[];
  locale: string;
  copy: Record<string, string>;
  /** The network that was connected a moment ago, when coming from there. */
  justConnected: string | null;
}) {
  const t = (k: string) => copy[k] ?? k;
  const tt = useMessages();
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>(() => channels.map((c) => c.id));
  const [topic, setTopic] = useState('');
  const [body, setBody] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<'ai' | 'now' | 'schedule' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const [ttChoice, setTtChoice] = useState<TikTokChoice>(EMPTY_TIKTOK_CHOICE);
  const [ytChoice, setYtChoice] = useState<YoutubeChoice>(EMPTY_YOUTUBE_CHOICE);
  const [ttBlock, setTtBlock] = useState<string | null>(null);

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    logStep('post_view', workspaceId, [...new Set(channels.map((c) => c.provider))].join(','));
  }, [channels, workspaceId]);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const chosen = useMemo(() => channels.filter((c) => picked.includes(c.id)), [channels, picked]);
  const providers = useMemo(() => [...new Set(chosen.map((c) => c.provider as string))], [chosen]);
  const inCreate = providers.filter((p) => firstPostRoute(p) === 'create');
  const mediaNeededBy = providers.filter((p) => needsMedia(p) && firstPostRoute(p) === 'quick');
  const videoNeededBy = mediaNeededBy.filter(needsVideo);
  const isVideo = !!file?.type.startsWith('video/');
  // Channels that can go out as text while the photo or video is missing.
  const textOnly = chosen.filter((c) => !needsMedia(c.provider) && firstPostRoute(c.provider) === 'quick');
  const tiktoks = useMemo(() => chosen.filter((c) => isTikTokProvider(c.provider)), [chosen]);
  const names = (list: string[]) => list.map((p) => providerLabel(p as ProviderId)).join(', ');
  const tomorrow = tomorrowAt(TOMORROW_HOUR);
  const timeLabel = tomorrow.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });

  const toggle = (id: string) => {
    setErr(null);
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const write = async () => {
    setErr(null);
    if (!topic.trim()) return setErr(t('fpErrTopic'));
    if (!providers.length) return setErr(t('fpErrChannel'));
    setBusy('ai');
    try {
      const variants = await generateSocial(createClient(), {
        topic: topic.trim().slice(0, 500),
        platforms: providers,
        thread: false,
        parts: 1,
        tone: 'auto',
        hashtags: true,
        workspace_id: workspaceId,
      });
      const v = pickVariant(variants, providers);
      if (v) setBody(withHashtags(v.posts[0] ?? '', v.hashtags));
      logStep('post_write', workspaceId, providers.join(','));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      logStep('post_error', workspaceId, `write: ${why}`);
      setErr(why);
    } finally {
      setBusy(null);
    }
  };

  /** Problems that stop any send; null when the post can go. */
  const problem = (forCreate: boolean): string | null => {
    if (!providers.length) return t('fpErrChannel');
    if (!body.trim()) return t('fpErrText');
    if (forCreate) return null;
    if (mediaNeededBy.length && !file) return fill(t('fpMediaNeeded'), { names: names(mediaNeededBy) });
    if (videoNeededBy.length && !isVideo) return fill(t('fpVideoNeeded'), { names: names(videoNeededBy) });
    const refused = mediaBlock(providers, file ? [{ kind: isVideo ? 'video' : 'image' }] : []);
    if (refused) return refused.message;
    if (tiktoks.length) {
      if (ttBlock) return ttBlock;
      const wrong = tiktokChoiceProblem(ttChoice);
      if (wrong) return tt(wrong);
    }
    const long = tooLongFor(body.trim(), providers);
    if (long) return fill(t('fpErrLong'), { name: providerLabel(long.provider as ProviderId), n: long.n, max: long.max });
    return null;
  };

  const send = async (mode: 'now' | 'schedule') => {
    const p = problem(false);
    if (p) return setErr(p);
    setErr(null);
    setBusy(mode);
    try {
      const when = mode === 'schedule' ? tomorrow : new Date();
      await createPost(createClient(), {
        workspaceId,
        userId,
        role,
        // The first line, as in Create: YouTube uses it as the video's title.
        title: body.trim().split('\n')[0].slice(0, 60),
        body: body.trim(),
        mode,
        scheduleIso: mode === 'schedule' ? when.toISOString() : null,
        channels: chosen,
        formats: Object.fromEntries(tiktoks.map((c) => [c.provider, isVideo ? 'video' : 'photo'])),
        targetOptions: { ...tiktokTargetOptions(ttChoice, providers), ...youtubeTargetOptions(ytChoice, providers) },
        files: file ? [{ file, kind: isVideo ? 'video' : 'image' }] : undefined,
      });
      clearSetupPicks();
      logStep('post_send', workspaceId, `${mode}: ${providers.join(',')}`);
      setDone({
        mode,
        approval: role === 'member',
        when: when.toLocaleString(locale, { weekday: 'long', hour: 'numeric', minute: '2-digit' }),
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      logStep('post_error', workspaceId, `send: ${why}`);
      setErr(why);
    } finally {
      setBusy(null);
    }
  };

  /** Not now: go to the dashboard, and don't bring this up after the next connect. */
  const skip = () => {
    document.cookie = `${FIRST_POST_SKIP_COOKIE}=${workspaceId}; path=/; max-age=${60 * 60 * 24 * 90}; samesite=lax`;
    clearSetupPicks();
    logStep('post_skip', workspaceId, null);
  };

  const pickFile = (f: File | null) => {
    if (f) {
      const bad = validateUpload({ name: f.name, size: f.size, kind: f.type.startsWith('video/') ? 'video' : 'image' });
      if (bad) return setErr(bad);
    }
    setFile(f);
    setErr(null);
  };

  /** Channels this step can't finish (Pinterest, Google Business...): hand everything to Create. */
  const continueInCreate = () => {
    const p = problem(true);
    if (p) return setErr(p);
    clearSetupPicks();
    logStep('post_create', workspaceId, providers.join(','));
    setHubHandoff({ prefill: { title: '', body: body.trim(), key: Date.now() }, files: file ? [file] : null });
    router.push('/post');
  };

  if (done) {
    return (
      <section className="rounded-3xl border border-line bg-card p-6 text-center sm:p-8" role="status">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-accent text-on-accent">
          <Check className="h-6 w-6" strokeWidth={3} aria-hidden="true" />
        </span>
        <h1 className="mt-4 font-display text-2xl font-extrabold tracking-tight">{t('fpDoneTitle')}</h1>
        <p className="mt-2 text-sm text-muted">
          {done.approval ? t('fpDoneApproval') : done.mode === 'now' ? t('fpDoneNow') : fill(t('fpDoneLater'), { when: done.when })}
        </p>
        <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
          <Link href="/queue" className="btn btn-primary">{t('fpQueue')}</Link>
          <Link href="/dashboard" className="btn btn-ghost">{t('fpDash')}</Link>
        </div>
      </section>
    );
  }

  const quick = !inCreate.length;
  const working = busy !== null;
  // Instagram, TikTok and YouTube start from the photo or video, not the text.
  const mediaFirst = quick && mediaNeededBy.length > 0;
  const mediaBox = (
      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">
          {t('fpMedia')}{' '}
          {mediaNeededBy.length ? null : <span className="font-semibold normal-case tracking-normal">({t('fpMediaOptional')})</span>}
        </p>
        {file && preview ? (
          <div className="flex items-center gap-3 rounded-2xl bg-surface p-2">
            {file.type.startsWith('video/') ? (
              <video src={preview} className="h-16 w-16 rounded-xl object-cover" muted playsInline />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="" className="h-16 w-16 rounded-xl object-cover" />
            )}
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{file.name}</span>
            <button type="button" onClick={() => setFile(null)} className="btn btn-ghost btn-sm" aria-label={t('fpMediaRemove')}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <label className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed border-line px-4 ${mediaFirst ? 'py-9' : 'py-4'} text-sm font-bold text-muted hover:border-ink/30 hover:text-ink`}>
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            {t(videoNeededBy.length ? 'fpVideoAdd' : 'fpMediaAdd')}
            <input
              type="file"
              accept={videoNeededBy.length ? 'video/*' : 'image/*,video/*'}
              className="sr-only"
              onChange={(e) => { pickFile(e.target.files?.[0] ?? null); e.target.value = ''; }}
            />
          </label>
        )}
        {mediaNeededBy.length && !file ? (
          <p className="mt-1.5 text-xs text-muted">
            {videoNeededBy.length
              ? fill(t('fpVideoNeeded'), { names: names(videoNeededBy) })
              : fill(t('fpMediaNeeded'), { names: names(mediaNeededBy) })}
            {textOnly.length ? (
              <>
                {' '}
                <button
                  type="button"
                  onClick={() => { setPicked(textOnly.map((c) => c.id)); setErr(null); }}
                  className="font-bold text-ink underline underline-offset-2"
                >
                  {fill(t('fpTextOnly'), { names: names([...new Set(textOnly.map((c) => c.provider as string))]) })}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
      </div>
  );

  return (
    <>
      <div className="mx-auto mb-7 max-w-xl text-center">
        {justConnected ? (
          <p role="status" className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs font-bold text-accent-ink">
            <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden="true" />
            {fill(t('fpConnected'), { name: providerLabel(justConnected as ProviderId) })}
          </p>
        ) : null}
        <p className="eyebrow mb-2">{t('fpEyebrow')}</p>
        <h1 className="font-display text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl">{t('fpTitle')}</h1>
        <p className="mt-2 text-sm text-muted">{t('fpSub')}</p>
      </div>

      <section className="space-y-5 rounded-3xl border border-line bg-card p-4 sm:p-6">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">{t('fpChannels')}</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('fpChannels')}>
            {channels.map((c) => {
              const on = picked.includes(c.id);
              const create = firstPostRoute(c.provider) === 'create';
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(c.id)}
                  className={`flex max-w-full items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-sm font-bold transition ${
                    on ? 'border-ink bg-surface ring-2 ring-accent' : 'border-line text-muted hover:border-ink/25'
                  }`}
                >
                  <BrandIcon provider={c.provider as BrandProvider} className="h-6 w-6" />
                  <span className="truncate">{c.display_name || c.handle || providerLabel(c.provider as ProviderId)}</span>
                  {create ? <span className="rounded-full bg-ink px-1.5 py-0.5 text-[10px] font-bold text-paper">{t('fpInCreate')}</span> : null}
                  {on ? <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden="true" /> : null}
                </button>
              );
            })}
            <Link
              href="/channels"
              onClick={() => logStep('post_connect', workspaceId, null)}
              className="flex items-center rounded-full border border-dashed border-line px-3 py-1.5 text-sm font-bold text-muted hover:border-ink/25 hover:text-ink"
            >
              {t('fpConnectMore')}
            </Link>
          </div>
          {inCreate.length ? <p className="mt-2 text-xs text-muted">{fill(t('fpInCreateNote'), { names: names(inCreate) })}</p> : null}
        </div>

        {mediaFirst ? mediaBox : null}

        <div>
          <label htmlFor="fp-topic" className="mb-2 block text-xs font-bold uppercase tracking-wide text-muted">{t('fpAbout')}</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {IDEAS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => { setTopic(`${t(k)}: `); setErr(null); document.getElementById('fp-topic')?.focus(); }}
                className="rounded-full bg-surface px-3 py-1 text-xs font-bold text-ink hover:ring-1 hover:ring-line"
              >
                {t(k)}
              </button>
            ))}
          </div>
          <textarea
            id="fp-topic"
            value={topic}
            onChange={(e) => { setTopic(e.target.value); setErr(null); }}
            placeholder={t('fpAboutPh')}
            rows={2}
            maxLength={500}
            className="w-full resize-none rounded-2xl bg-surface px-3.5 py-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
          />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void write()} disabled={working} className="btn btn-primary">
              {busy === 'ai' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : body ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
              {busy === 'ai' ? t('fpWriting') : body ? t('fpAgain') : t('fpWrite')}
            </button>
            <span className="text-xs text-muted">{fill(t('fpCost'), { n: AI_COST })}</span>
          </div>
        </div>

        <div>
          <label htmlFor="fp-body" className="mb-2 block text-xs font-bold uppercase tracking-wide text-muted">{t('fpCaption')}</label>
          <textarea
            id="fp-body"
            value={body}
            onChange={(e) => { setBody(e.target.value); setErr(null); }}
            placeholder={t('fpCaptionPh')}
            rows={6}
            className="w-full rounded-2xl bg-surface px-3.5 py-3 text-sm leading-relaxed text-ink focus:outline-none focus:ring-2 focus:ring-accent"
          />
        </div>

        {mediaFirst ? null : mediaBox}

        {quick && providers.includes('youtube') ? (
          <div className="border-t border-line pt-4">
            <YoutubeOptions value={ytChoice} onChange={setYtChoice} text={body} />
          </div>
        ) : null}

        {quick && tiktoks.length ? (
          <div className="border-t border-line pt-4">
            <TikTokOptions
              workspaceId={workspaceId}
              channels={tiktoks}
              value={ttChoice}
              onChange={(v) => { setTtChoice(v); setErr(null); }}
              isPhoto={!!file && !isVideo}
              kinds={file ? [isVideo ? 'video' : 'image'] : []}
              videoUrl={isVideo ? (preview ?? undefined) : undefined}
              onBlock={setTtBlock}
            />
          </div>
        ) : null}

        {err ? <p role="alert" className="rounded-xl bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#b42318]">{err}</p> : null}

        <div className="flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center">
          {quick ? (
            <>
              <button type="button" onClick={() => void send('now')} disabled={working} className="btn btn-bolt">
                {busy === 'now' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                {t('fpNow')}
              </button>
              <button type="button" onClick={() => void send('schedule')} disabled={working} className="btn btn-ghost">
                {busy === 'schedule' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CalendarClock className="h-4 w-4" aria-hidden="true" />}
                {fill(t('fpTomorrow'), { time: timeLabel })}
              </button>
            </>
          ) : (
            <button type="button" onClick={continueInCreate} disabled={working} className="btn btn-bolt">
              {t('fpContinue')}
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <Link href="/dashboard" onClick={skip} className="text-center text-sm font-semibold text-muted hover:text-ink sm:ml-auto">
            {t('fpSkip')}
          </Link>
        </div>
      </section>
    </>
  );
}
