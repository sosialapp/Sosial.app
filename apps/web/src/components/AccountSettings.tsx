'use client';

/**
 * Account settings, web port of the mobile Account screen: identity header,
 * cloud session, notification/email/password rows, connect + plan + team,
 * report inbox, changelog, legal. Writes go to the real backend (profiles,
 * workspaces, auth, reports), so the phone picks them up on next sync.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PRIVACY_URL, TERMS_URL } from '@/lib/instance';
import { useRouter } from 'next/navigation';
import {
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  CloudUpload,
  Compass,
  CreditCard,
  FileText,
  Film,
  Flag,
  Image as ImageIcon,
  Camera,
  LogOut,
  KeyRound,
  Mail,
  MessageCircle,
  Scale,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Users,
} from '@/components/icons';
import ThemeToggle from '@/components/ThemeToggle';
import { clearTourSeen } from '@/components/tour/steps';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fileToAvatarDataUrl } from '@/lib/avatar';
import { useMessages } from '@/lib/i18n/client';
import { fill } from '@/lib/i18n/locales';
import { createClient } from '@/lib/supabase/client';
import { LOCALE_COOKIE, LOCALE_COOKIE_ATTRS, LOCALE_META } from '@/lib/i18n/locales';
import { useSignedUrl } from '@/lib/useSignedUrl';
import SegmentedPills from '@/components/ui/segmented-pills';
import PasswordInput from '@/components/PasswordInput';

type View = 'main' | 'notif' | 'email' | 'password' | 'report' | 'changelog' | 'legal' | 'delete' | 'ticket';
type ReportKind = 'bug' | 'idea' | 'billing' | 'other' | 'safety';

interface UserReport {
  id: string;
  kind: string;
  subject: string;
  body: string;
  status: string;
  admin_note: string;
  attachments: string[];
  created_at: string;
  updated_at: string;
}

interface TicketMessage {
  id: string;
  author: 'user' | 'support';
  body: string;
  created_at: string;
}

const MAX_ATTACHMENTS = 5;
const MAX_FILE_MB = 10;
const TICKET_STATUSES: Record<string, { label: string; tone: string }> = {
  open: { label: 'stTicketOpen', tone: 'bg-[#FFF4DC] text-[#8a6116] dark:bg-[#332a15] dark:text-[#e8c877]' },
  triaged: { label: 'stTicketTriaged', tone: 'bg-[#E8F0FB] text-[#2d5a9e] dark:bg-[#182338] dark:text-[#8db4ec]' },
  resolved: { label: 'stTicketResolved', tone: 'bg-[#EDF3EC] text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]' },
  closed: { label: 'stTicketClosed', tone: 'bg-paper-dim text-muted' },
};

const CHANGELOG = [
  {
    v: '1.0.0',
    notes: [
      'Post hub: composer, templates, publish queue and ideas',
      'Web account connect for every network, same vault as mobile',
      'AI captions, studio copy and picture search',
      'Calendar month, week and day time management',
      'Per-channel analytics with delivery tracking',
    ],
  },
];

function Switch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-accent' : 'bg-line'}`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[1.375rem]' : 'left-0.5'}`}
      />
    </button>
  );
}

/** A labelled group of rows: small heading, then one card with hairlines. */
function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      {title ? <p className="eyebrow px-1">{title}</p> : null}
      <Card className="mt-2 divide-y divide-line-soft overflow-hidden">{children}</Card>
    </section>
  );
}

function Row({
  icon,
  label,
  sub,
  href,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  sub?: string;
  href?: string;
  onClick?: () => void;
  danger?: boolean;
}) {
  const inner = (
    <>
      <span
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl [&_svg]:h-[18px] [&_svg]:w-[18px] ${
          danger ? 'bg-[#FDEBEC] text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]' : 'bg-surface text-ink'
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-bold ${danger ? 'text-[#9F2F2D]' : ''}`}>{label}</span>
        {sub ? <span className="block truncate text-xs text-muted">{sub}</span> : null}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" />
    </>
  );
  const cls =
    'flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-bone dark:hover:bg-white/5 sm:px-5';
  if (href) {
    return (
      <Link href={href} className={cls}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}

function TicketImage({ path, userId }: { path: string; userId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const sb = createClient();
        const { data, error } = await sb.storage.from('report-media').createSignedUrl(path, 3600);
        if (!alive) return;
        if (error || !data?.signedUrl) throw new Error(error?.message ?? 'no url');
        setUrl(data.signedUrl);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => { alive = false; };
  }, [path, userId]);
  if (failed) {
    return (
      <span className="flex h-20 w-20 items-center justify-center rounded-xl border border-line bg-paper-dim text-[10px] font-bold text-faint">
        Unavailable
      </span>
    );
  }
  if (!url) {
    return <span className="h-20 w-20 animate-pulse rounded-xl bg-paper-dim" aria-hidden="true" />;
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Ticket attachment" className="h-20 w-20 rounded-xl border border-line object-cover" />
    </a>
  );
}

export default function AccountSettings({
  email,
  workspaceId,
  workspaceName,
  planLabel,
  role,
  canRename,
  userId,
  initialNotif,
  initialLocale,
  locales,
}: {
  email: string;
  workspaceId: string;
  workspaceName: string;
  planLabel: string;
  role: string;
  canRename: boolean;
  userId: string;
  initialNotif: { posts: boolean; comments: boolean; weekly: boolean; marketing: boolean };
  initialLocale: string;
  locales: readonly string[];
}) {
  const router = useRouter();
  const t = useMessages();
  const [view, setView] = useState<View>('main');
  const [notif, setNotif] = useState(initialNotif);
  const [locale, setLocale] = useState(initialLocale);
  const [langSaved, setLangSaved] = useState(false);
  const [notifSaved, setNotifSaved] = useState(false);
  const [draftName, setDraftName] = useState(workspaceName);
  const [pw1, setPw1] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [repKind, setRepKind] = useState<ReportKind>('bug');
  const [repSubject, setRepSubject] = useState('');
  const [repBody, setRepBody] = useState('');
  const [repBusy, setRepBusy] = useState(false);
  const [repFiles, setRepFiles] = useState<File[]>([]);
  const [myTickets, setMyTickets] = useState<UserReport[] | null>(null);
  const [thread, setThread] = useState<TicketMessage[]>([]);
  /** Latest support reply on the open ticket, until the user opens it. */
  const [supportUpdate, setSupportUpdate] = useState<{
    ticketId: string;
    messageId: string;
    subject: string;
    preview: string;
  } | null>(null);
  const [tkReply, setTkReply] = useState('');
  const [tkBusy, setTkBusy] = useState(false);
  const [cloudInfo, setCloudInfo] = useState(false);
  const [delArmed, setDelArmed] = useState(false);
  const [delWord, setDelWord] = useState('');
  const [delBusy, setDelBusy] = useState(false);
  const [avatarPath, setAvatarPath] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [photoMenu, setPhotoMenu] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  /** Signed URL for the stored avatar (retried, so it shows on arrival). */
  const avatarUrl = useSignedUrl(avatarPath, 'avatars', 3600);
  useEffect(() => setAvatarFailed(false), [avatarUrl]);

  /** Load the stored avatar path (retried: the edge call can race the session). */
  useEffect(() => {
    let dead = false;
    (async () => {
      const sb = createClient();
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const { data, error } = await sb.functions.invoke('profile-avatar', { method: 'GET' });
          if (!error) {
            const p = (data as { avatar_url?: string | null } | null)?.avatar_url ?? null;
            if (!dead) setAvatarPath(p);
            return;
          }
        } catch { /* session not ready yet, retry */ }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    })();
    return () => { dead = true; };
  }, []);

  /** A support reply on the open ticket, until this browser opens it. */
  useEffect(() => {
    let dead = false;
    const check = async () => {
      try {
        const sb = createClient();
        const { data: tickets } = await sb
          .from('reports')
          .select('id, subject, status')
          .eq('user_id', userId)
          .in('status', ['open', 'triaged'])
          .order('updated_at', { ascending: false })
          .limit(1);
        const ticket = (tickets ?? [])[0] as { id?: string; subject?: string } | undefined;
        if (!ticket?.id) {
          if (!dead) setSupportUpdate(null);
          return;
        }
        const { data: msgs } = await sb
          .from('report_messages')
          .select('id, author, body')
          .eq('report_id', ticket.id)
          .order('created_at', { ascending: false })
          .limit(1);
        const m = (msgs ?? [])[0] as { id?: string; author?: string; body?: string } | undefined;
        if (!m?.id || m.author !== 'support') {
          if (!dead) setSupportUpdate(null);
          return;
        }
        let seen: string | null = null;
        try {
          seen = localStorage.getItem(`sosial_support_seen_${ticket.id}`);
        } catch { /* private mode: show it */ }
        if (!dead) {
          setSupportUpdate(
            seen === m.id
              ? null
              : { ticketId: ticket.id, messageId: m.id, subject: ticket.subject ?? '', preview: m.body ?? '' },
          );
        }
      } catch {
        if (!dead) setSupportUpdate(null);
      }
    };
    void check();
    const onFocus = () => {
      if (document.visibilityState === 'visible') void check();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      dead = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [userId]);

  /** Upload → compress server-side → refresh. */
  async function changeAvatar(file: File) {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setErr(null);
    try {
      const b64 = await fileToAvatarDataUrl(file);
      if (!b64) throw new Error(t('asErrImgFormat'));
      const sb = createClient();
      const { data, error } = await sb.functions.invoke('profile-avatar', {
        body: { image_base64: b64 },
      });
      if (error) throw new Error(error.message);
      const msg = (data as { error?: string } | null)?.error;
      if (msg) throw new Error(msg);
      setAvatarPath((data as { avatar_url?: string }).avatar_url ?? null);
      setNote(t('asNoteAvatarSaved'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrAvatar'));
    } finally {
      setAvatarBusy(false);
    }
  }

  /** Pull the Google account picture (one click for Google users). */
  async function useGooglePicture() {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setErr(null);
    try {
      const sb = createClient();
      const { data, error } = await sb.functions.invoke('profile-avatar', {
        body: { source: 'google' },
      });
      if (error) throw new Error(error.message);
      const msg = (data as { error?: string } | null)?.error;
      if (msg) throw new Error(msg);
      setAvatarPath((data as { avatar_url?: string }).avatar_url ?? null);
      setNote(t('asNoteGooglePfp'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrNoGoogle'));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function removeAvatar() {
    if (avatarBusy) return;
    setAvatarBusy(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.functions.invoke('profile-avatar', { method: 'DELETE' });
      if (error) throw new Error(error.message);
      setAvatarPath(null);
      setNote(t('asNoteAvatarRemoved'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrAvatarRemove'));
    } finally {
      setAvatarBusy(false);
    }
  }

  const initial = (email || workspaceName || 'S')[0].toUpperCase();
  const title =
    view === 'main' ? t('asTitleAccount') : view === 'notif' ? t('asTitleNotif') : view === 'email' ? t('asTitleEmail')
    : view === 'password' ? t('asTitlePassword')
    : view === 'changelog' ? t('asTitleNew') : view === 'report' || view === 'ticket' ? t('asTitleSupport')
    : view === 'delete' ? t('asTitleDelete') : t('asTitleLegal');

  async function flipNotif(key: 'posts' | 'comments' | 'weekly' | 'marketing') {
    const col = key === 'posts' ? 'notif_posts' : key === 'comments' ? 'notif_comments' : key === 'marketing' ? 'notif_marketing' : 'notif_weekly';
    const next = { ...notif, [key]: !notif[key] };
    setNotif(next);
    setNotifSaved(false);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.from('profiles').update({ [col]: next[key] }).eq('id', userId);
      if (error) throw new Error(error.message);
      setNotifSaved(true);
    } catch (e) {
      setNotif(initialNotif);
      setErr(e instanceof Error ? e.message : 'Could not save that preference.');
    }
  }

  /** Language: cookie drives the site immediately, profiles.locale syncs the app. */
  async function changeLang(next: string) {
    setLocale(next);
    setLangSaved(false);
    document.cookie = `${LOCALE_COOKIE}=${next}; ${LOCALE_COOKIE_ATTRS}`;
    try {
      const sb = createClient();
      const { error } = await sb.from('profiles').update({ locale: next }).eq('id', userId);
      if (error) throw new Error(error.message);
      setLangSaved(true);
    } finally {
      router.refresh();
    }
  }

  async function saveName() {
    const name = draftName.trim() || 'My team';
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      const sb = createClient();
      const { error } = await sb.from('workspaces').update({ name }).eq('id', workspaceId);
      if (error) throw new Error(error.message);
      setNote(t('asNoteWsSaved'));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrWsSave'));
    } finally {
      setBusy(false);
    }
  }

  async function deleteMyData() {
    if (delWord.trim().toLowerCase() !== 'confirm') {
      setErr(t('asErrConfirmWord'));
      return;
    }
    setDelBusy(true);
    setErr(null);
    setNote(null);
    try {
      const sb = createClient();
      const { data, error } = await sb.functions.invoke('delete-account', {
        body: { confirmation: 'confirm' },
      });
      if (error) throw new Error(error.message);
      const msg = (data as { error?: string } | null)?.error;
      if (msg) throw new Error(msg);
      // Server data is gone, drop this browser's cloud tokens, then sign out.
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k?.startsWith('sosial_cloud_')) localStorage.removeItem(k);
        }
      } catch {}
      await fetch('/auth/signout', { method: 'POST' });
      router.replace('/');
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not delete your data.');
    } finally {
      setDelBusy(false);
    }
  }

  async function savePassword() {
    setErr(null);
    setNote(null);
    if (pw1.length < 6) {
      setErr(t('asErrPwShort'));
      return;
    }
    if (pw1 !== pw2) {
      setErr(t('asErrPwDiffer'));
      return;
    }
    setBusy(true);
    try {
      const sb = createClient();
      const { error } = await sb.auth.updateUser({ password: pw1 });
      if (error) throw new Error(error.message);
      setPw1('');
      setPw2('');
      setNote(t('asNotePwSaved'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrPwSave'));
    } finally {
      setBusy(false);
    }
  }

  const openTicket = myTickets?.find((t) => t.status === 'open' || t.status === 'triaged') ?? null;

  async function loadTickets() {
    setMyTickets(null);
    try {
      const sb = createClient();
      const { data, error } = await sb
        .from('reports')
        .select('id, kind, subject, body, status, admin_note, attachments, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as UserReport[];
      setMyTickets(rows);
      const live = rows.find((r) => r.status === 'open' || r.status === 'triaged');
      if (live) await loadThread(live.id);
      else setThread([]);
    } catch {
      setMyTickets([]);
    }
  }

  function openSupportUpdate() {
    if (supportUpdate) {
      try {
        localStorage.setItem(`sosial_support_seen_${supportUpdate.ticketId}`, supportUpdate.messageId);
      } catch { /* private mode */ }
    }
    setSupportUpdate(null);
    setErr(null);
    setNote(null);
    setView('ticket');
    void loadTickets();
  }

  async function loadThread(reportId: string) {    try {
      const sb = createClient();
      const { data } = await sb
        .from('report_messages')
        .select('id, author, body, created_at')
        .eq('report_id', reportId)
        .order('created_at', { ascending: true });
      const rows = (data ?? []) as TicketMessage[];
      setThread(rows);
      const last = rows[rows.length - 1];
      if (last?.author === 'support') {
        try {
          localStorage.setItem(`sosial_support_seen_${reportId}`, last.id);
        } catch { /* private mode */ }
        setSupportUpdate((cur) => (cur?.ticketId === reportId ? null : cur));
      }
    } catch {
      setThread([]);
    }
  }

  async function sendTicketReply() {
    const body = tkReply.trim();
    if (!openTicket || !body || tkBusy) return;
    setTkBusy(true);
    setErr(null);
    try {
      const sb = createClient();
      const { error } = await sb.from('report_messages').insert({ report_id: openTicket.id, author: 'user', body });
      if (error) throw new Error(error.message);
      setTkReply('');
      await loadThread(openTicket.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asTkErr'));
    } finally {
      setTkBusy(false);
    }
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    setErr(null);
    const next = [...repFiles];
    for (const f of Array.from(list)) {
      if (next.length >= MAX_ATTACHMENTS) {
        setErr(fill(t('asErrMaxShots'), { n: MAX_ATTACHMENTS }));
        break;
      }
      if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) {
        setErr(t('asErrShotsOnly'));
        continue;
      }
      if (f.size > MAX_FILE_MB * 1024 * 1024) {
        setErr(fill(t('asErrFileBig'), { name: f.name, mb: MAX_FILE_MB }));
        continue;
      }
      next.push(f);
    }
    setRepFiles(next);
  }

  async function uploadAttachments(reportId: string): Promise<string[]> {
    const sb = createClient();
    const names: string[] = [];
    for (const f of repFiles) {
      const ext = (f.name.split('.').pop() ?? 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
      const path = `${userId}/${reportId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext || 'png'}`;
      const { error } = await sb.storage.from('report-media').upload(path, f, {
        contentType: f.type || 'image/png',
        upsert: false,
      });
      if (error) throw new Error(`Upload failed (${f.name}): ${error.message}`);
      names.push(path);
    }
    return names;
  }

  async function sendReport() {
    setErr(null);
    if (!repBody.trim()) {
      setErr(t('asErrDescribe'));
      return;
    }
    if (openTicket) {
      setErr(t('asErrOpenTicket'));
      return;
    }
    setRepBusy(true);
    try {
      const sb = createClient();
      const { data: created, error } = await sb
        .from('reports')
        .insert({
          workspace_id: workspaceId,
          user_id: userId,
          email,
          kind: repKind,
          subject: repSubject.trim(),
          body: repBody.trim(),
        })
        .select('id')
        .single();
      if (error) throw new Error(error.message);
      const id = (created as { id: string }).id;
      if (repFiles.length > 0) {
        const names = await uploadAttachments(id);
        await sb.from('reports').update({ attachments: names }).eq('id', id);
      }
      setRepKind('bug');
      setRepSubject('');
      setRepBody('');
      setRepFiles([]);
      setView('ticket');
      setNote(t('asNoteTicketSent'));
      await loadTickets();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('asErrReport'));
    } finally {
      setRepBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-6 sm:px-6">
      <button
        type="button"
        onClick={() => (view === 'main' ? router.push('/dashboard') : setView('main'))}
        aria-label={view === 'main' ? t('asBackDash') : t('asBackAccount')}
        className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-card text-ink transition hover:bg-paper"
      >
        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
      </button>
      <h1 className="mt-4 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h1>

      {note ? (
        <p className="mt-3 flex items-center gap-2 rounded-xl bg-[#EDF3EC] px-3.5 py-2.5 text-xs font-bold text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]">
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          {note}
        </p>
      ) : null}
      {err ? (
        <p className="mt-3 rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {err}
        </p>
      ) : null}

      {view === 'main' ? (
        <>
          {/* Who you are: one card. The photo actions live behind the avatar,
              the facts are one quiet line, the plan opens Billing, and Sign
              out is its own row at the end of the page. */}
          <Card className="mt-4 p-5 sm:p-6">
            <div className="flex items-center gap-4">
              <Popover open={photoMenu} onOpenChange={setPhotoMenu}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={t('asPhotoMenu')}
                    className="group relative shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                  >
                    {avatarUrl && !avatarFailed ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={avatarUrl} alt="Profile picture" onError={() => setAvatarFailed(true)} className="h-14 w-14 rounded-full border border-line object-cover sm:h-16 sm:w-16" />
                    ) : (
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-ink font-display text-xl font-extrabold text-paper sm:h-16 sm:w-16 sm:text-2xl">
                        {initial}
                      </span>
                    )}
                    <span
                      aria-hidden="true"
                      className="absolute -right-0.5 -bottom-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-card bg-surface text-ink transition group-hover:bg-paper-dim"
                    >
                      <Camera className="h-3 w-3" />
                    </span>
                    {avatarBusy ? (
                      <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40" aria-hidden="true">
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                      </span>
                    ) : null}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="!w-52 !p-1.5">
                  <label className="flex h-9 cursor-pointer items-center rounded-lg px-2.5 text-sm font-medium transition hover:bg-paper-dim">
                    {avatarUrl ? t('asChange') : t('asAddPhoto')}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        setPhotoMenu(false);
                        if (f) void changeAvatar(f);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoMenu(false);
                      void useGooglePicture();
                    }}
                    className="flex h-9 w-full items-center rounded-lg px-2.5 text-left text-sm font-medium transition hover:bg-paper-dim"
                  >
                    {t('asUseGoogle')}
                  </button>
                  {avatarUrl ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoMenu(false);
                        void removeAvatar();
                      }}
                      className="flex h-9 w-full items-center rounded-lg px-2.5 text-left text-sm font-medium text-[#9F2F2D] transition hover:bg-paper-dim dark:text-[#f2a8a8]"
                    >
                      {t('asRemove')}
                    </button>
                  ) : null}
                </PopoverContent>
              </Popover>
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-base font-extrabold tracking-tight sm:text-lg">{email || t('asNoEmail')}</p>
                <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm text-muted">
                  <span className="max-w-full truncate">{workspaceName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{role}</span>
                  <span aria-hidden="true">·</span>
                  <Link href="/billing" className="font-semibold text-accent-ink transition hover:opacity-80 dark:text-accent">
                    {planLabel} {t('asPlanWord')} ›
                  </Link>
                </p>
              </div>
            </div>
          </Card>

          {supportUpdate ? (
            <div className="rounded-2xl border border-[#E9C766] bg-[#FDF3D7] p-4 text-[#1C1A14] sm:p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#FFC62E]">
                  <MessageCircle className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold">{t('asSupportUpdateTitle')}</p>
                  {supportUpdate.subject ? (
                    <p className="truncate text-xs font-semibold text-[#1C1A14]/60">{supportUpdate.subject}</p>
                  ) : null}
                  <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-[#1C1A14]/70">{supportUpdate.preview}</p>
                </div>
                <button
                  type="button"
                  onClick={openSupportUpdate}
                  className="btn btn-primary btn-sm w-full shrink-0 sm:w-auto"
                >
                  {t('asSupportUpdateCta')}
                </button>
              </div>
            </div>
          ) : null}

          <Section title={t('asSecAccount')}>
            <Row icon={<Bell aria-hidden="true" />} label={t('asRowNotif')} sub={t('asRowNotifSub')} onClick={() => setView('notif')} />
            <Row icon={<Mail aria-hidden="true" />} label={t('asRowEmailWs')} sub={`${email || t('asSetEmail')} · ${workspaceName}`} onClick={() => { setDraftName(workspaceName); setView('email'); }} />
            <Row icon={<KeyRound aria-hidden="true" />} label={t('asRowPassword')} onClick={() => { setPw1(''); setPw2(''); setView('password'); }} />
          </Section>

          <Section title={t('asSecWorkspace')}>
            <Row icon={<CreditCard aria-hidden="true" />} label={t('asRowPlan')} sub={t('asRowPlanSub')} href="/billing" />
            {role === 'owner' || role === 'admin' ? (
              <Row icon={<Users aria-hidden="true" />} label={t('asRowTeam')} sub={t('asRowTeamSub')} href="/team" />
            ) : null}
            <Row icon={<CirclePlus aria-hidden="true" />} label={t('asRowConnect')} sub={t('asRowConnectSub')} href="/channels" />
            <Row
              icon={<CloudUpload aria-hidden="true" />}
              label={t('asRowCloud')}
              sub={t('asRowCloudSub')}
              onClick={() => setCloudInfo((v) => !v)}
            />
            {cloudInfo ? (
              <p className="px-5 py-3 text-xs leading-relaxed text-muted">
                {t('asCloudInfo')}
              </p>
            ) : null}
          </Section>

          <Section title={t('asSecPrefs')}>
            <div className="flex items-center gap-3 px-4 py-3 sm:px-5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">{t('asAppearance')}</span>
                <span className="block text-xs text-muted">{t('asAppearanceSub')}</span>
              </span>
              <ThemeToggle />
            </div>
            <div className="flex items-center gap-3 px-4 py-3 sm:px-5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">
                  {t('asLangRow')}
                  {langSaved ? ' ✓' : ''}
                </span>
                <span className="block text-xs text-muted">{t('asLangSub')}</span>
              </span>
              <select
                value={locale}
                onChange={(e) => void changeLang(e.target.value)}
                className="rounded-lg border border-line bg-paper px-2 py-1.5 text-sm font-semibold text-ink"
                aria-label={t('asLangRow')}
              >
                {locales.map((l) => (
                  <option key={l} value={l}>
                    {LOCALE_META[l as keyof typeof LOCALE_META]?.name ?? l}
                  </option>
                ))}
              </select>
            </div>
          </Section>

          <Section title={t('asSecHelp')}>
            <Row icon={<Flag aria-hidden="true" />} label={t('asRowSupport')} sub={openTicket ? t('asSupportOpen') : t('asSupportNew')} onClick={() => { setErr(null); setNote(null); setView('ticket'); void loadTickets(); }} />
            <Row icon={<Star aria-hidden="true" />} label={t('asRowRate')} sub={t('asRowRateSub')} onClick={() => setView('report')} />
            <Row icon={<Sparkles aria-hidden="true" />} label={t('asRowNew')} sub={t('asRowChangelog')} onClick={() => setView('changelog')} />
            <Row
              icon={<Compass aria-hidden="true" />}
              label={t('tourReplay')}
              sub={t('tourReplaySub')}
              onClick={() => {
                clearTourSeen();
                window.dispatchEvent(new CustomEvent('sosial:tour-replay'));
                setNote(t('tourReplayDone'));
              }}
            />
          </Section>

          <Section title={t('asSecLegal')}>
            {PRIVACY_URL ? <Row icon={<ShieldCheck aria-hidden="true" />} label={t('asRowPrivacy')} href={PRIVACY_URL} /> : null}
            {TERMS_URL ? <Row icon={<FileText aria-hidden="true" />} label={t('asRowTerms')} href={TERMS_URL} /> : null}
            <Row icon={<Scale aria-hidden="true" />} label={t('asRowLegal')} onClick={() => setView('legal')} />
          </Section>

          <Section>
            <form action="/auth/signout" method="post">
              <button
                type="submit"
                className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-bone dark:hover:bg-white/5 sm:px-5"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface text-ink [&_svg]:h-[18px] [&_svg]:w-[18px]">
                  <LogOut aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 text-sm font-bold">{t('asSignOut')}</span>
              </button>
            </form>
          </Section>

          <Section>
            <Row
              danger
              icon={<Trash2 aria-hidden="true" />}
              label={t('asDeleteCard')}
              sub={t('asDeleteCardSub')}
              onClick={() => { setDelArmed(false); setDelWord(''); setErr(null); setNote(null); setView('delete'); }}
            />
          </Section>
          <div className="h-10" />
        </>
      ) : null}

      {view === 'notif' ? (
        <Card className="mt-4 divide-y divide-line-soft overflow-hidden">
          {([
            { key: 'posts', label: t('asNotifPosts'), sub: t('asNotifPostsSub') },
            { key: 'comments', label: t('asNotifComments'), sub: t('asNotifCommentsSub') },
            { key: 'weekly', label: t('asNotifWeekly'), sub: t('asNotifWeeklySub') },
            { key: 'marketing', label: t('asNotifMarketing'), sub: t('asNotifMarketingSub') },
          ] as const).map((r) => (
            <div key={r.key} className="flex items-center gap-3 px-5 py-4">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">{r.label}</span>
                <span className="block text-xs text-muted">{r.sub}</span>
              </span>
              <Switch on={notif[r.key]} onToggle={() => void flipNotif(r.key)} label={r.label} />
            </div>
          ))}
          <p className="px-5 py-3 text-xs leading-relaxed text-muted">
            {fill(t('asNotifSaved'), { check: notifSaved ? ' ✓' : '' })}
          </p>
        </Card>
      ) : null}

      {view === 'email' ? (
        <Card className="mt-4 space-y-3 p-5">
          <div>
            <p className="text-xs font-bold text-muted">{t('asEmail')}</p>
            <p className="mt-1 text-sm font-bold">{email || t('asNoEmail')}</p>
            <p className="mt-0.5 text-[11px] text-faint">{t('asEmailManaged')}</p>
          </div>
          <div>
            <p className="text-xs font-bold text-muted">{t('asTeamOrg')}</p>
            {canRename ? (
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={t('tmTeamPh')}
                aria-label={t('asWsNameAria')}
                className="field mt-1"
              />
            ) : (
              <p className="mt-1 text-sm font-bold">{workspaceName}</p>
            )}
            {!canRename ? (
              <p className="mt-0.5 text-[11px] text-faint">{t('asRenameOnly')}</p>
            ) : null}
          </div>
          {canRename ? (
            <Button onClick={() => void saveName()} disabled={busy} className="w-full">
              {busy ? t('tmSaving') : t('tmSave')}
            </Button>
          ) : null}
        </Card>
      ) : null}

      {view === 'password' ? (
        <Card className="mt-4 space-y-3 p-5">
          <div>
            <p className="text-xs font-bold text-muted">{t('asNewPw')}</p>
            <PasswordInput
              value={pw1}
              onChange={(e) => setPw1(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
              aria-label={t('asNewPw')}
              className="field mt-1"
            />
          </div>
          <div>
            <p className="text-xs font-bold text-muted">{t('asConfirm')}</p>
            <PasswordInput
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
              aria-label={t('asConfirmPwAria')}
              className="field mt-1"
            />
          </div>
          <Button onClick={() => void savePassword()} disabled={busy} className="w-full">
            {busy ? t('asUpdating') : t('asUpdatePw')}
          </Button>
        </Card>
      ) : null}

      {view === 'ticket' ? (
        myTickets === null ? (
          <Card className="mt-4 p-6 text-center text-sm text-muted">{t('asLoading')}</Card>
        ) : openTicket ? (
          <div className="mt-4 space-y-3">
            {openTicket.attachments?.length ? (
              <Card className="p-5">
                <p className="text-xs font-bold text-muted">{t('asYourShots')}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {openTicket.attachments.map((p) => (
                    <TicketImage key={p} path={p} userId={userId} />
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-faint">{t('asAttachNote')}</p>
              </Card>
            ) : null}
            <Card className="p-5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`rounded-full px-2.5 py-1 font-bold ${TICKET_STATUSES[openTicket.status]?.tone ?? 'bg-paper-dim text-muted'}`}>
                  {TICKET_STATUSES[openTicket.status] ? t(TICKET_STATUSES[openTicket.status].label) : openTicket.status}
                </span>
                <span className="rounded-full border border-line bg-paper px-2.5 py-1 font-bold text-soft capitalize">{openTicket.kind}</span>
                <span className="min-w-0 flex-1 text-right text-muted">{new Date(openTicket.created_at).toLocaleDateString()}</span>
              </div>
              {openTicket.subject ? (
                <h3 className="mt-3 font-display text-base font-extrabold">{openTicket.subject}</h3>
              ) : null}
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-soft">{openTicket.body}</p>
              {thread.length ? (
                <div className="mt-4 grid gap-2">
                  {thread.map((m) => (
                    <div
                      key={m.id}
                      className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                        m.author === 'user' ? 'ml-auto bg-ink text-bone' : 'bg-paper-dim text-soft'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.body}</p>
                      <p className={`mt-1 text-[10px] ${m.author === 'user' ? 'text-bone opacity-60' : 'text-faint'}`}>
                        {m.author === 'user' ? t('asTkYou') : t('asTkSupport')} · {new Date(m.created_at).toLocaleString()}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-4 text-xs text-muted">{t('asReplyNote')}</p>
              )}
              <div className="mt-4 flex items-end gap-2">
                <textarea
                  value={tkReply}
                  onChange={(e) => setTkReply(e.target.value)}
                  placeholder={t('asTkPlaceholder')}
                  rows={2}
                  maxLength={4000}
                  aria-label={t('asTkPlaceholder')}
                  className="field min-h-[56px] resize-y !text-xs"
                />
                <Button onClick={() => void sendTicketReply()} disabled={tkBusy || !tkReply.trim()}>
                  {tkBusy ? t('tmSending') : t('asTkSend')}
                </Button>
              </div>
            </Card>
            <Card className="p-5">
              <p className="text-xs leading-relaxed text-muted">
                {t('asTicketInfo')}
              </p>
            </Card>
          </div>
        ) : (
          <Card className="mt-4 space-y-3 p-5">
            <p className="text-xs leading-relaxed text-muted">
              {t('asNewTicketInfo')}
            </p>
            <SegmentedPills
              ariaLabel={t('asReportKindAria')}
              size="sm"
              buttonClassName="flex-1 capitalize"
              value={repKind}
              onChange={setRepKind}
              options={(['bug', 'idea', 'billing', 'other', 'safety'] as const).map((k) => ({ value: k, label: k === 'safety' ? 'child safety' : k }))}
            />
            <input
              value={repSubject}
              onChange={(e) => setRepSubject(e.target.value)}
              placeholder={t('asSubjectPh')}
              aria-label={t('asSubjectAria')}
              className="field !text-xs"
            />
            <textarea
              value={repBody}
              onChange={(e) => setRepBody(e.target.value)}
              placeholder={t('asDetailsPh')}
              rows={5}
              aria-label={t('asDetailsAria')}
              className="field min-h-[120px] resize-y !text-xs"
            />
            {repFiles.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {repFiles.map((f, i) => (
                  <span key={`${f.name}-${i}`} className="flex items-center gap-1.5 rounded-full border border-line bg-paper-dim px-2.5 py-1 text-[11px] font-bold text-soft">
                    {f.type.startsWith('video/') ? (
                      <Film className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span className="max-w-[140px] truncate">{f.name}</span>
                    <button
                      type="button"
                      aria-label={fill(t('asRemoveFile'), { name: f.name })}
                      onClick={() => setRepFiles(repFiles.filter((_, j) => j !== i))}
                      className="text-faint transition hover:text-ink"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-line px-4 py-3 text-xs font-bold text-muted transition hover:border-faint hover:text-ink">
              <ImageIcon className="h-4 w-4" aria-hidden="true" />
              {fill(t('asAttach'), { n: MAX_ATTACHMENTS, mb: MAX_FILE_MB })}
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
            </label>
            <Button onClick={() => void sendReport()} disabled={repBusy} className="w-full">
              <Send className="h-4 w-4" aria-hidden="true" />
              {repBusy ? t('tmSending') : t('asSubmitTicket')}
            </Button>
          </Card>
        )
      ) : null}

      {view === 'changelog' ? (
        <div className="mt-4 space-y-3">
          {CHANGELOG.map((c) => (
            <Card key={c.v} className="p-5">
              <p className="font-display text-base font-extrabold">v{c.v}</p>
              <ul className="mt-2 space-y-1.5">
                {c.notes.map((n) => (
                  <li key={n} className="text-xs leading-relaxed text-muted">
                    • {n}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      ) : null}

      {view === 'delete' ? (
        <Card className="mt-4 border-red-500/40 p-5">
          <p className="flex items-center gap-2 text-sm font-extrabold text-red-500">
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {t('asDeleteBanner')}
          </p>
          <ul className="mt-3 space-y-1.5 text-xs leading-relaxed text-muted">
            <li>{t('asDelWs')}</li>
            <li>{t('asDelTeammates')}</li>
            <li>{t('asDelMemberships')}</li>
            <li>{t('asDelTokens')}</li>
            <li>{t('asDelSubs')}</li>
          </ul>
          {!delArmed ? (
            <Button
              variant="outline"
              className="mt-4 w-full border-red-500/50 text-red-500 hover:bg-red-500/10"
              onClick={() => { setDelArmed(true); setErr(null); }}
            >
              {t('asDelUnderstand')}
            </Button>
          ) : (
            <>
              <p className="mt-4 text-xs font-bold text-soft">
                {t('asDelType')}
              </p>
              <input
                value={delWord}
                onChange={(e) => setDelWord(e.target.value)}
                placeholder="confirm"
                autoComplete="off"
                aria-label={t('asDelTypeAria')}
                className="field mt-2 !text-xs"
              />
              <Button
                className="mt-3 w-full bg-red-600 text-white hover:bg-red-700"
                disabled={delBusy || delWord.trim().toLowerCase() !== 'confirm'}
                onClick={() => void deleteMyData()}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                {delBusy ? t('asDeleting') : t('asDelForever')}
              </Button>
            </>
          )}
        </Card>
      ) : null}

      {view === 'legal' ? (
        <Card className="mt-4 p-5">
          <p className="text-sm leading-relaxed text-soft">
            {t('asLegal1')}
          </p>
          <p className="mt-3 text-sm leading-relaxed text-soft">
            {t('asLegal2')}
          </p>
          <p className="mt-3 text-sm leading-relaxed text-soft">
            {t('asLegal3')}
          </p>
        </Card>
      ) : null}
    </div>
  );
}
