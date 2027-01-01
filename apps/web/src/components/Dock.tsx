'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { gsap } from 'gsap';
import {
  Bot,
  CalendarDays,
  ChartColumn,
  CircleUserRound,
  FileInput,
  Home,
  LayoutGrid,
  LayoutTemplate,
  Library,
  Lightbulb,
  Link2,
  LogOut,
  MessageCircle,
  Palette,
  PenLine,
  Send,
  Settings,
  ShoppingBag,
  SquareKanban,
  Users,
  Smartphone,
} from '@/components/icons';
import SosialBolt from '@/components/SosialBolt';
import type { AppMode } from '@/lib/appMode';
import { useAppMode } from './useAppMode';
import PostIcon from '@/components/PostIcon';
import { useMessages, useT } from '@/lib/i18n/client';
import { navMessages } from '@/lib/i18n/nav';
import { createClient } from '@/lib/supabase/client';

type DockItem = {
  href?: string;
  label: string;
  match: (pathname: string) => boolean;
  icon: React.ReactNode;
  /** Pastel icon colour, icons only; selection stays yellowish. */
  tint?: string;
  hero?: boolean;
  popup?: boolean;
  tour?: string;
  badge?: number;
};

/** Unseen comments + messages (community_unseen); clears when a Community section is opened. */
function useCommunityUnseen(workspaceId: string, on: boolean) {
  const [count, setCount] = useState(0);
  const fetchUnseen = useCallback(async () => {
    const { data, error } = await createClient().rpc('community_unseen', { p_workspace: workspaceId });
    if (error) return;
    const j = (data ?? {}) as { comments?: number; messages?: number };
    setCount(Number(j.comments ?? 0) + Number(j.messages ?? 0));
  }, [workspaceId]);
  useEffect(() => {
    if (!on) return;
    void fetchUnseen();
    // A hidden tab (left open all day) doesn't poll; focus catches it up.
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void fetchUnseen();
    }, 60_000);
    const onChange = () => void fetchUnseen();
    window.addEventListener('focus', onChange);
    window.addEventListener('sosial:community-seen', onChange);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onChange);
      window.removeEventListener('sosial:community-seen', onChange);
    };
  }, [fetchUnseen, on]);
  return count;
}

/** Zap proposals waiting for a person (beta workspaces only). */
function useZapWaiting(workspaceId: string, on: boolean) {
  const [count, setCount] = useState(0);
  const fetchWaiting = useCallback(async () => {
    const { count: n, error } = await createClient()
      .from('zap_actions')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('status', 'proposed')
      .in('kind', ['reply', 'dm', 'handover', 'post', 'rule']);
    if (!error) setCount(n ?? 0);
  }, [workspaceId]);
  useEffect(() => {
    if (!on) return;
    void fetchWaiting();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void fetchWaiting();
    }, 60_000);
    const onChange = () => void fetchWaiting();
    window.addEventListener('focus', onChange);
    window.addEventListener('sosial:zap-changed', onChange);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onChange);
      window.removeEventListener('sosial:zap-changed', onChange);
    };
  }, [on, fetchWaiting]);
  return on ? count : 0;
}

/** The grid menu: the Post hub's other sections, each at its own URL. */
const MENU_PATHS = ['/post-templates', '/post-ideas', '/post-import', '/post-bank'];

/**
 * Phones and tablets (computers have Sidebar). Left rail nav: home, calendar, post, automation, the grid menu, community, analytics, profile.
 * Icons lift to the right on hover (discrete per-item mouseenter, no
 * cursor tracking). The grid menu (templates, ideas, import, content bank,
 * profile link) opens to the right of the rail. The mode follows the page
 * (lib/appMode): opening the link page is Profile link mode, and that rail's
 * Social media tile goes back to Home.
 */
export default function Dock({ workspaceId, initialMode = 'social', zap = false, zapPreview = false, crm = false, whatsapp = false, live = true }: {
  workspaceId: string;
  /** The last mode used (cookie), for pages both modes share. */
  initialMode?: AppMode;
  /** Workspace is on the Zap beta (p264): show the Zap item. */
  zap?: boolean;
  /** The Zap preview (p304): the item shows, with no waiting badge. */
  zapPreview?: boolean;
  /** This team has the CRM (p360). */
  crm?: boolean;
  /** The WhatsApp page is open to this person (p364). */
  whatsapp?: boolean;
  /** On screen now, so its counts keep up. */
  live?: boolean;
}) {
  const t = useMessages();
  const unseen = useCommunityUnseen(workspaceId, live);
  const zapWaiting = useZapWaiting(workspaceId, zap && live);
  const pathname = usePathname();
  const search = useSearchParams();
  const nav = useT(navMessages);
  const { mode: last } = useAppMode(initialMode);
  // The CRM was the last mode, but this team doesn't have it.
  const mode = last === 'crm' && !crm ? 'social' : last;
  const dockRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const ITEMS: DockItem[] = [
    {
      href: '/dashboard',
      label: t('dockHome'),
      match: (p) => p === '/dashboard' || p === '/queue' || p.startsWith('/dashboard/'),
      tint: '#6C9BF5',
      icon: <Home className="h-6 w-6" aria-hidden="true" />,
    },
    {
      href: '/calendar',
      label: t('dockCalendar'),
      match: (p) => p === '/calendar' || p.startsWith('/calendar/'),
      tint: '#F0924E',
      icon: <CalendarDays className="h-6 w-6" aria-hidden="true" />,
    },
    {
      href: '/post',
      label: t('dockPost'),
      match: (p) => p === '/post' || p === '/create' || p === '/new' || p === '/composer' || p.startsWith('/post/') || p.startsWith('/create/') || p.startsWith('/new/') || p.startsWith('/composer/'),
      tint: '#4CAF7D',
      icon: <PostIcon className="h-6 w-6" />,
    },
    {
      href: '/community/automations',
      label: t('dockAuto'),
      match: (p) => p.startsWith('/community/automations') || p.startsWith('/community/api'),
      tint: '#E6B422',
      icon: <Bot className="h-6 w-6" aria-hidden="true" />,
    },
    ...(zap || zapPreview
      ? [{
          href: '/zap',
          label: zapWaiting > 0 ? `Zap, ${zapWaiting} waiting` : 'Zap',
          match: (p: string) => p === '/zap' || p.startsWith('/zap/'),
          tint: '#F5B700',
          badge: zapWaiting,
          icon: <SosialBolt className="h-6 w-6" />,
        } satisfies DockItem]
      : []),
    {
      label: t('dockMenu'),
      match: (p) => MENU_PATHS.includes(p),
      hero: true,
      popup: true,
      icon: <LayoutGrid className="h-6 w-6" strokeWidth={2.2} aria-hidden="true" />,
    },
    {
      href: '/community',
      label: unseen > 0 ? `${t('dockCommunity')}, ${unseen} new` : t('dockCommunity'),
      match: (p) => p === '/community' || (p.startsWith('/community/') && !p.startsWith('/community/automations') && !p.startsWith('/community/api')),
      tint: '#3FB8C9',
      tour: 'community-badge',
      badge: unseen,
      icon: <MessageCircle className="h-6 w-6" aria-hidden="true" />,
    },
    {
      href: '/analytics',
      label: t('dockAnalytics'),
      match: (p) => p === '/analytics' || p.startsWith('/analytics/'),
      tint: '#9B7EDE',
      icon: <ChartColumn className="h-6 w-6" aria-hidden="true" />,
    },
    {
      href: '/profile',
      label: t('dockProfile'),
      match: (p) => p === '/profile' || p === '/channels' || p.startsWith('/profile/') || p.startsWith('/channels/'),
      tint: '#E87EA1',
      icon: <CircleUserRound className="h-6 w-6" aria-hidden="true" />,
    },
  ];

  // Profile link mode: the link page's own sections, then the shared Profile.
  const view = search.get('view');
  const onLink = (v: string | null) => (p: string) => p === '/link-page/edit' && (v ? view === v : !view || view === 'content');
  const LINK_ITEMS: DockItem[] = [
    { href: '/dashboard', label: t('modeSocial'), match: () => false, tint: '#6C9BF5', icon: <Send className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page', label: t('dockLinkPages'), match: (p) => p === '/link-page', tint: '#E6B422', icon: <LayoutGrid className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page/edit', label: t('dockLinkEdit'), match: onLink(null), tint: '#4CAF7D', icon: <PenLine className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page/edit?view=insights', label: t('dockLinkInsights'), match: onLink('insights'), tint: '#9B7EDE', icon: <ChartColumn className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page/edit?view=shop', label: t('dockLinkShop'), match: onLink('shop'), tint: '#F0924E', icon: <ShoppingBag className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page/edit?view=design', label: t('dockLinkDesign'), match: onLink('design'), tint: '#E87EA1', icon: <Palette className="h-6 w-6" aria-hidden="true" /> },
    { href: '/link-page/edit?view=settings', label: t('dockLinkSettings'), match: onLink('settings'), tint: '#6C9BF5', icon: <Settings className="h-6 w-6" aria-hidden="true" /> },
    ITEMS[ITEMS.length - 1],
  ];
  const CRM_ITEMS: DockItem[] = [
    LINK_ITEMS[0],
    { href: '/crm', label: nav('home'), match: (p) => p === '/crm', tint: '#E6B422', icon: <Home className="h-6 w-6" aria-hidden="true" /> },
    { href: '/crm/chats', label: nav('chats'), match: (p) => p.startsWith('/crm/chats'), tint: '#3FB8C9', icon: <MessageCircle className="h-6 w-6" aria-hidden="true" /> },
    { href: '/crm/leads', label: nav('leads'), match: (p) => p.startsWith('/crm/leads'), tint: '#4CAF7D', icon: <SquareKanban className="h-6 w-6" aria-hidden="true" /> },
    { href: '/crm/customers', label: nav('customers'), match: (p) => p.startsWith('/crm/customers'), tint: '#9B7EDE', icon: <Users className="h-6 w-6" aria-hidden="true" /> },
    ...(whatsapp ? [{ href: '/crm/whatsapp', label: 'WhatsApp', match: (p: string) => p.startsWith('/crm/whatsapp'), tint: '#25D366', icon: <Smartphone className="h-6 w-6" aria-hidden="true" /> }] : []),
    { href: '/crm/apps', label: 'Apps', match: (p) => p.startsWith('/crm/apps'), tint: '#F0924E', icon: <LayoutGrid className="h-6 w-6" aria-hidden="true" /> },
    ITEMS[ITEMS.length - 1],
  ];
  const items = mode === 'link' ? LINK_ITEMS : mode === 'crm' ? CRM_ITEMS : ITEMS;

  const MENU_OPTIONS = [
    {
      href: '/post-templates',
      label: t('hubTabTemplates'),
      desc: t('dockTemplatesDesc'),
      icon: <LayoutTemplate className="h-4 w-4" aria-hidden="true" />,
    },
    {
      href: '/post-ideas',
      label: t('hubTabIdeas'),
      desc: t('dockIdeasDesc'),
      icon: <Lightbulb className="h-4 w-4" aria-hidden="true" />,
    },
    {
      href: '/post-import',
      label: t('hubTabImport'),
      desc: t('dockImportDesc'),
      icon: <FileInput className="h-4 w-4" aria-hidden="true" />,
    },
    {
      href: '/post-bank',
      label: t('hubTabBank'),
      desc: t('dockBankDesc'),
      icon: <Library className="h-4 w-4" aria-hidden="true" />,
    },
    {
      href: '/link-page',
      label: t('modeLink'),
      desc: t('dockLinkPageDesc'),
      icon: <Link2 className="h-4 w-4" aria-hidden="true" />,
    },
    ...(crm
      ? [{ href: '/crm', label: nav('crm'), desc: `${nav('leads')}, ${nav('customers')}`, icon: <SquareKanban className="h-4 w-4" aria-hidden="true" /> }]
      : []),
  ];

  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    gsap.from(dock, { x: -24, autoAlpha: 0, duration: 0.55, ease: 'power3.out' });

    const items = Array.from(dock.querySelectorAll<HTMLElement>('[data-dock-item]'));
    const icons = items.map((el) => el.querySelector<HTMLElement>('[data-dock-icon]')).filter((el): el is HTMLElement => !!el);
    if (!items.length || !icons.length) return;
    gsap.set(icons, { transformOrigin: '50% 50%' });

    const reset = () =>
      gsap.to(icons, { duration: 0.4, x: 0, scale: 1, ease: 'power3.out', overwrite: 'auto' });

    const removers: (() => void)[] = [];
    items.forEach((item, i) => {
      const enter = () => {
        icons.forEach((icon, j) => {
          const d = Math.abs(i - j);
          gsap.to(icon, {
            duration: 0.32,
            x: d === 0 ? 8 : d === 1 ? 4 : 0,
            scale: d === 0 ? 1.14 : d === 1 ? 1.06 : 1,
            ease: 'back.out(2)',
            overwrite: 'auto',
          });
        });
      };
      item.addEventListener('mouseenter', enter);
      removers.push(() => item.removeEventListener('mouseenter', enter));
    });
    dock.addEventListener('mouseleave', reset);
    return () => {
      removers.forEach((fn) => fn());
      dock.removeEventListener('mouseleave', reset);
    };
    // A new mode is a new set of icons: bind the lift to them (and slide the rail in again).
  }, [mode]);

  useEffect(() => {
    if (!menuOpen) return;
    const links = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    links()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu();
        return;
      }
      // Arrow keys walk the menu, like the pill's tabs did.
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const all = links();
      if (!all.length) return;
      e.preventDefault();
      const at = all.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown' ? (at + 1) % all.length : (at - 1 + all.length) % all.length;
      all[next]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    closeMenu();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  return (
    <nav aria-label="Primary" className="pointer-events-none fixed inset-y-0 left-0 z-40 flex items-center pl-1.5 sm:pl-3 lg:hidden">
      {menuOpen ? (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={closeMenu}
          className="pointer-events-auto fixed inset-0 cursor-default"
        />
      ) : null}
      <div
        ref={dockRef}
        data-tour="dock"
        className="pointer-events-auto flex flex-col items-center gap-1.5 rounded-3xl border border-line bg-card/90 px-2.5 py-3 shadow-[0_18px_50px_-16px_rgba(25,21,18,0.45)] backdrop-blur-xl"
      >
        {items.map((item) => {
          const active = item.match(pathname);
          const tile = (
            <>
              {/* Tooltip pins to the right of the rail so the lift can never cover it. */}
              <span className="pointer-events-none absolute left-full top-1/2 z-20 ml-3 -translate-y-1/2 whitespace-nowrap rounded-lg bg-[#191512] px-2.5 py-1 text-[11px] font-medium text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                {item.label}
              </span>
              <span
                data-dock-icon
                className={`flex h-11 w-11 items-center justify-center rounded-2xl transition-colors duration-150 ${
                  item.hero ? 'bg-accent text-on-accent shadow-[0_8px_20px_-8px_rgba(255,198,46,0.8)]' : ''
                } ${
                  item.hero
                    ? active
                      ? 'opacity-100 ring-2 ring-accent ring-offset-2 ring-offset-card'
                      : 'opacity-100'
                    : active
                      ? 'bg-accent-soft opacity-100'
                      : 'opacity-100 group-hover:bg-paper-dim'
                }`}
                style={item.hero || !item.tint ? undefined : { color: item.tint }}
              >
                {item.icon}
              </span>
              {item.badge ? (
                <span className="absolute -right-0.5 top-0 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-extrabold leading-none text-[#0b1220] ring-2 ring-card">
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              ) : null}
            </>
          );
          if (item.popup) {
            return (
              <div key={item.label} data-dock-item className="group relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-label={item.label}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-current={active ? 'page' : undefined}
                  data-tour="dock-menu"
                  className="group block"
                >
                  {tile}
                </button>
                {menuOpen ? (
                  <div
                    ref={menuRef}
                    role="menu"
                    aria-label={item.label}
                    className="absolute left-full top-0 z-30 ml-4 w-60 rounded-2xl border border-line bg-card p-1.5 text-left shadow-[0_24px_60px_-16px_rgba(25,21,18,0.45)]"
                  >
                    {MENU_OPTIONS.map((o) => (
                      <Link
                        key={o.href}
                        href={o.href}
                        role="menuitem"
                        aria-current={pathname === o.href ? 'page' : undefined}
                        onClick={closeMenu}
                        className={`flex items-center gap-3 rounded-xl px-3 py-2.5 outline-none transition hover:bg-bone focus-visible:bg-bone dark:hover:bg-white/5 dark:focus-visible:bg-white/5 ${
                          pathname === o.href ? 'bg-accent-soft' : ''
                        }`}
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-paper-dim text-ink">
                          {o.icon}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-sm font-bold">{o.label}</span>
                          <span className="block truncate text-xs text-muted">{o.desc}</span>
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          }
          return (
            <Link
              key={`${item.label}-${item.href}`}
              href={item.href!}
              data-dock-item
              data-tour={item.tour}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              className="group relative block"
            >
              {tile}
            </Link>
          );
        })}
        <SignOutItem onOpen={closeMenu} />
      </div>
    </nav>
  );
}

/** Sign-out tile pinned under Profile, asks first, then POSTs to /auth/signout. */
function SignOutItem({ onOpen }: { onOpen: () => void }) {
  const t = useMessages();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirmOpen]);

  function signOut() {
    if (busy) return;
    setBusy(true);
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/auth/signout';
    document.body.appendChild(form);
    form.submit();
  }

  return (
    <div data-dock-item className="group relative">
      {confirmOpen ? (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => setConfirmOpen(false)}
          className="pointer-events-auto fixed inset-0 z-20 cursor-default"
        />
      ) : null}
      <button
        type="button"
        onClick={() => {
          if (!confirmOpen) onOpen();
          setConfirmOpen((v) => !v);
        }}
        aria-label={t('dockSignOut')}
        aria-expanded={confirmOpen}
        className="group relative z-30 block"
      >
        <span className="pointer-events-none absolute left-full top-1/2 z-20 ml-3 -translate-y-1/2 whitespace-nowrap rounded-lg bg-[#191512] px-2.5 py-1 text-[11px] font-medium text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          {t('dockSignOut')}
        </span>
        <span
          data-dock-icon
          className="flex h-11 w-11 items-center justify-center rounded-2xl opacity-100 transition-colors duration-150 group-hover:bg-paper-dim"
          style={{ color: '#E0655F' }}
        >
          <LogOut className="h-6 w-6" aria-hidden="true" />
        </span>
      </button>
      {confirmOpen ? (
        <div
          role="alertdialog"
          aria-label={t('dockSignOutQ')}
          aria-describedby="dock-signout-desc"
          className="absolute left-full top-0 z-30 ml-4 w-60 rounded-2xl border border-line bg-card p-4 text-left shadow-[0_24px_60px_-16px_rgba(25,21,18,0.45)]"
        >
          <p className="text-sm font-bold">{t('dockSignOutQ')}</p>
          <p id="dock-signout-desc" className="mt-1 text-xs leading-relaxed text-muted">
            {t('dockSignOutB')}
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => setConfirmOpen(false)} className="btn btn-ghost flex-1 !py-2 !text-xs">
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={signOut}
              disabled={busy}
              className="btn btn-primary flex-1 !py-2 !text-xs"
            >
              {busy ? t('signingOut') : t('dockSignOut')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
