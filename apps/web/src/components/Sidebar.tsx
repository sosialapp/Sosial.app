'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  Bot,
  CalendarDays,
  ChartColumn,
  CircleUserRound,
  Code,
  Columns2,
  FileInput,
  Home,
  LayoutGrid,
  LayoutTemplate,
  Library,
  Lightbulb,
  Link2,
  ListOrdered,
  LogOut,
  MessageCircle,
  Palette,
  PenLine,
  Plug,
  Plus,
  Search,
  Send,
  Settings,
  ShoppingBag,
  SquareKanban,
  Users,
  Smartphone,
} from '@/components/icons';
import SosialBolt from '@/components/SosialBolt';
import Dock from '@/components/Dock';
import { foldMotion } from '@/components/foldMotion';
import ThemeToggle from '@/components/ThemeToggle';
import { useWide } from '@/components/useWide';
import { useMessages, useT } from '@/lib/i18n/client';
import { modeForPath, type AppMode } from '@/lib/appMode';
import { fill } from '@/lib/i18n/locales';
import { navMessages } from '@/lib/i18n/nav';
import { createClient } from '@/lib/supabase/client';

const QuickFind = dynamic(() => import('@/components/QuickFind'), { ssr: false });

/** Remembered in a cookie so the server draws the right width at once. */
const NAV_COOKIE = 'sosial_nav';

type NavLink = {
  href: string;
  label: string;
  icon: typeof Home;
  match: (path: string) => boolean;
  /** Icon colour in the folded dock. */
  tint: string;
  tour?: string;
  badge?: number;
  /** Something here needs fixing: a quiet red dot, with the reason read out. */
  alert?: string;
};

const under = (...roots: string[]) => (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`));

/** A number that refreshes every minute, on focus and on `event`; a hidden tab doesn't poll. */
function useLiveCount(read: () => Promise<number | null>, event: string, on: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const go = async () => {
      const n = await read();
      if (live && n !== null) setCount(n);
    };
    const refresh = () => void go();
    refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 60_000);
    window.addEventListener('focus', refresh);
    window.addEventListener(event, refresh);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(event, refresh);
    };
  }, [read, event, on]);
  return on ? count : 0;
}

/**
 * The signed-in app's navigation. Computers get this menu, everything by name;
 * folded, the same buttons become one icon dock, names on hover. The team
 * switcher and the bell sit on top but belong to the layout (one copy, shared
 * with the phone's top bar). Phones and tablets keep their icon rail (Dock).
 */
export default function Sidebar({
  workspaceId,
  zap = false,
  zapPreview = false,
  crm = false,
  whatsapp = false,
  reconnect = 0,
  initialMini = false,
  initialMode,
  demo = false,
}: {
  workspaceId: string;
  /** Workspace is on the Zap beta (p264): show the Zap item. */
  zap?: boolean;
  /** The Zap preview (p304): the item shows, with no waiting badge. */
  zapPreview?: boolean;
  /** This team has the CRM (p360). */
  crm?: boolean;
  /** The WhatsApp page is open to this person (p364). */
  whatsapp?: boolean;
  /** Accounts that lost their connection. */
  reconnect?: number;
  /** Folded to the icon dock last time (cookie). */
  initialMini?: boolean;
  initialMode?: AppMode;
  /** Inside a picture of the app on a public page: nothing to press. */
  demo?: boolean;
}) {
  const t = useT(navMessages);
  const tm = useMessages();
  const pathname = usePathname();
  const search = useSearchParams();
  const [mini, setMini] = useState(initialMini);
  const [finding, setFinding] = useState(false);
  const wide = useWide();

  const readUnseen = useCallback(async () => {
    const { data, error } = await createClient().rpc('community_unseen', { p_workspace: workspaceId });
    if (error) return null;
    const j = (data ?? {}) as { comments?: number; messages?: number };
    return Number(j.comments ?? 0) + Number(j.messages ?? 0);
  }, [workspaceId]);
  const readZap = useCallback(async () => {
    const { count, error } = await createClient()
      .from('zap_actions')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('status', 'proposed')
      .in('kind', ['reply', 'dm', 'handover', 'post', 'rule']);
    return error ? null : (count ?? 0);
  }, [workspaceId]);
  const unseen = useLiveCount(readUnseen, 'sosial:community-seen', wide);
  const zapWaiting = useLiveCount(readZap, 'sosial:zap-changed', zap && wide);

  const composing = under('/post', '/create', '/new', '/composer')(pathname) && !search.get('filter');
  const groups: { title?: string; links: NavLink[] }[] = [
    {
      links: [
        { href: '/dashboard', label: t('home'), icon: Home, tint: '#6C9BF5', match: under('/dashboard') },
        { href: '/calendar', label: t('calendar'), icon: CalendarDays, tint: '#F0924E', match: (p) => p.startsWith('/calendar') },
        { href: '/queue', label: t('posts'), icon: ListOrdered, tint: '#4CAF7D', match: (p) => under('/queue')(p) || (under('/post')(p) && !!search.get('filter')) },
        { href: '/community', label: t('inbox'), icon: MessageCircle, tint: '#3FB8C9', match: (p) => p === '/community', tour: 'community-badge', badge: unseen },
        { href: '/analytics', label: t('analytics'), icon: ChartColumn, tint: '#9B7EDE', match: under('/analytics') },
      ],
    },
    {
      title: t('library'),
      links: [
        { href: '/post-bank', label: t('bank'), icon: Library, tint: '#C98A5B', match: under('/post-bank', '/content-bank') },
        { href: '/post-ideas', label: t('ideas'), icon: Lightbulb, tint: '#E6B422', match: under('/post-ideas') },
        { href: '/post-templates', label: t('templates'), icon: LayoutTemplate, tint: '#E87EA1', match: under('/post-templates') },
        { href: '/post-import', label: t('import'), icon: FileInput, tint: '#6FA8DC', match: under('/post-import', '/import') },
      ],
    },
    {
      title: t('grow'),
      links: [
        { href: '/community/automations', label: t('auto'), icon: Bot, tint: '#5CB88A', match: under('/community/automations') },
        ...(zap || zapPreview
          ? [{ href: '/zap', label: t('zap'), icon: SosialBolt, tint: '#F5B700', match: under('/zap'), badge: zapWaiting } satisfies NavLink]
          : []),
        ...(crm ? [{ href: '/crm', label: t('crm'), icon: SquareKanban, tint: '#4CAF7D', match: under('/crm') } satisfies NavLink] : []),
        { href: '/link-page', label: t('link'), icon: Link2, tint: '#8E86E8', match: under('/link-page') },
        { href: '/community/api', label: t('api'), icon: Code, tint: '#E08A5F', match: under('/community/api') },
      ],
    },
  ];
  // On the profile link pages the menu is that page's own sections, as the
  // phone's rail does (Dock), with the way back to everything else on top.
  // The CRM does the same.
  const area = modeForPath(pathname);
  const onLinkPages = area === 'link';
  const view = search.get('view') ?? 'content';
  const section = (v: string) => (p: string) => p === '/link-page/edit' && view === v;
  const linkGroups: typeof groups = [
    { links: [{ href: '/dashboard', label: tm('modeSocial'), icon: Send, tint: '#6C9BF5', match: () => false }] },
    {
      title: t('link'),
      links: [
        { href: '/link-page', label: tm('dockLinkPages'), icon: LayoutGrid, tint: '#E6B422', match: (p) => p === '/link-page' },
        { href: '/link-page/edit', label: tm('dockLinkEdit'), icon: PenLine, tint: '#4CAF7D', match: section('content') },
        { href: '/link-page/edit?view=insights', label: tm('dockLinkInsights'), icon: ChartColumn, tint: '#9B7EDE', match: section('insights') },
        { href: '/link-page/edit?view=shop', label: tm('dockLinkShop'), icon: ShoppingBag, tint: '#F0924E', match: section('shop') },
        { href: '/link-page/edit?view=design', label: tm('dockLinkDesign'), icon: Palette, tint: '#E87EA1', match: section('design') },
        { href: '/link-page/edit?view=settings', label: tm('dockLinkSettings'), icon: Settings, tint: '#6FA8DC', match: section('settings') },
      ],
    },
  ];
  const crmGroups: typeof groups = [
    linkGroups[0],
    {
      title: t('crm'),
      links: [
        { href: '/crm', label: t('home'), icon: Home, tint: '#E6B422', match: (p) => p === '/crm' },
        { href: '/crm/chats', label: t('chats'), icon: MessageCircle, tint: '#3FB8C9', match: under('/crm/chats') },
        { href: '/crm/leads', label: t('leads'), icon: SquareKanban, tint: '#4CAF7D', match: under('/crm/leads') },
        { href: '/crm/customers', label: t('customers'), icon: Users, tint: '#9B7EDE', match: under('/crm/customers') },
        ...(whatsapp ? [{ href: '/crm/whatsapp', label: 'WhatsApp', icon: Smartphone, tint: '#25D366', match: under('/crm/whatsapp') } satisfies NavLink] : []),
        { href: '/crm/apps', label: 'Apps', icon: LayoutGrid, tint: '#F0924E', match: under('/crm/apps') },
      ],
    },
  ];
  const shown = onLinkPages ? linkGroups : area === 'crm' ? crmGroups : groups;
  const foot: NavLink[] = [
    {
      href: '/channels',
      label: t('channels'),
      icon: Plug, tint: '#4BA9B5',
      match: under('/channels'),
      alert: reconnect ? fill(t('fix'), { n: reconnect }) : undefined,
    },
    // "Settings" is the link page's own there, so the account goes by Profile.
    { href: '/profile', label: onLinkPages ? tm('dockProfile') : t('settings'), icon: onLinkPages ? CircleUserRound : Settings, tint: '#8E949E', match: under('/profile', '/team', '/billing') },
  ];

  const menu = useRef<HTMLDivElement>(null);
  const fold = () => {
    const next = !mini;
    const change = () =>
      flushSync(() => {
        setMini(next);
        setTip(null);
      });
    if (menu.current) foldMotion(menu.current, change);
    else change();
    document.cookie = `${NAV_COOKIE}=${next ? 'mini' : 'full'}; path=/; max-age=31536000; samesite=lax`;
  };

  // Ctrl K (or Cmd K) finds anything from anywhere.
  useEffect(() => {
    if (demo || !wide) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinding((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [demo, wide]);

  // Folded: the name of the button under the pointer (or keyboard), beside the dock.
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const name = (e: SyntheticEvent) => {
    if (!mini || demo) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('a, button');
    const text = el?.closest('[role="alertdialog"]') ? null : (el?.getAttribute('aria-label') ?? el?.querySelector('.side-text')?.textContent);
    if (!el || !text || (e.type === 'focus' && !el.matches(':focus-visible'))) return setTip(null);
    const r = el.getBoundingClientRect();
    setTip({ text, top: r.top + r.height / 2, left: e.currentTarget.getBoundingClientRect().right + 10 });
  };

  const row = (l: NavLink) => {
    const on = l.match(pathname);
    return (
      <Link key={l.href} href={l.href} aria-current={on ? 'page' : undefined} data-tour={l.tour} style={{ '--tint': l.tint } as CSSProperties} className="side-row">
        <l.icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
        <span className="side-text min-w-0 flex-1 truncate">{l.label}</span>
        {l.badge ? (
          <span className="side-badge" aria-label={fill(t('new'), { n: l.badge })}>
            {l.badge > 99 ? '99+' : l.badge}
          </span>
        ) : null}
        {l.alert ? <span className="side-alert" role="img" aria-label={l.alert} title={l.alert} /> : null}
      </Link>
    );
  };

  return (
    <>
      <Dock workspaceId={workspaceId} initialMode={initialMode} zap={zap} zapPreview={zapPreview} crm={crm} whatsapp={whatsapp} live={!wide} />
      <div ref={menu} id="side-menu" className="side max-lg:hidden" data-mini={mini} data-demo={demo || undefined} data-tour="dock" onMouseOver={name} onMouseLeave={() => setTip(null)} onFocus={name} onBlur={() => setTip(null)}>
        <span aria-hidden="true" className="side-bg" />
        <div className="side-quick">
          <Link href="/post" aria-current={composing ? 'page' : undefined} data-tour="dashboard-create" className="side-new">
            <span aria-hidden="true" className="side-new-bg" />
            <Plus className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            <span className="side-text">{t('newPost')}</span>
          </Link>
          <button
            type="button"
            onClick={() => (demo ? undefined : setFinding(true))}
            aria-label={t('search')}
            title={mini ? undefined : `${t('search')} (Ctrl K)`}
            aria-keyshortcuts="Control+K Meta+K"
            className="icon-btn side-find"
          >
            <Search className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </div>
          <nav key={area === 'link' || area === 'crm' ? area : 'main'} aria-label="Primary" className="side-nav">
            {shown.map((g, i) => (
              <div key={g.title ?? i} className="side-group">
                {g.title ? <p className="side-title">{g.title}</p> : null}
                {g.links.map(row)}
              </div>
            ))}
          </nav>
          <div className="side-foot">
            {foot.map(row)}
            <div className="side-tools">
              <SignOut label={t('signOut')} mini={mini} />
              {demo ? null : <ThemeToggle quiet />}
              <button
                type="button"
                onClick={fold}
                aria-expanded={!mini}
                aria-controls="side-menu"
                aria-label={mini ? t('expand') : t('collapse')}
                title={mini ? undefined : t('collapse')}
                className="icon-btn side-fold"
              >
                <Columns2 className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
            </div>
          </div>
      </div>

      {tip && mini ? (
        <span aria-hidden="true" className="side-tip max-lg:hidden" style={{ top: tip.top, left: tip.left }}>
          {tip.text}
        </span>
      ) : null}

      {finding ? (
        <QuickFind
          workspaceId={workspaceId}
          links={[
            { href: '/post', label: t('newPost'), icon: Plus },
            ...groups.flatMap((g) => g.links),
            { href: '/channels', label: t('connect'), icon: Plug },
            { href: '/team', label: t('team'), icon: Settings },
            { href: '/billing', label: t('billing'), icon: Settings },
            foot[1],
          ]}
          onClose={() => setFinding(false)}
        />
      ) : null}
    </>
  );
}

/** Sign out, asked once more in place, then a POST to /auth/signout. */
function SignOut({ label, mini }: { label: string; mini: boolean }) {
  const t = useMessages();
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAsking(false);
    };
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setAsking(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [asking]);

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setAsking((v) => !v)} aria-expanded={asking} aria-label={label} title={mini ? undefined : label} className="icon-btn side-out">
        <LogOut className="h-[18px] w-[18px]" aria-hidden="true" />
      </button>
      {asking ? (
        <form
          method="post"
          action="/auth/signout"
          role="alertdialog"
          aria-label={t('dockSignOutQ')}
          className="menu absolute bottom-full left-0 z-30 mb-2 w-60 p-4"
        >
          <p className="text-sm font-medium">{t('dockSignOutQ')}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted">{t('dockSignOutB')}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => setAsking(false)} className="btn btn-ghost btn-sm flex-1">
              {t('cancel')}
            </button>
            <button type="submit" autoFocus className="btn btn-primary btn-sm flex-1">
              {t('dockSignOut')}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
