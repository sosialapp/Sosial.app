'use client';

import { navMessages } from '@/lib/i18n/nav';
import { Fragment, useEffect, useState } from 'react';
import IntegrationsTab from '@/components/IntegrationsTab';
import { useRouter } from 'next/navigation';
import { announceChannelsChanged } from '@/components/ChannelWatch';
import { AlertTriangle, ChevronDown, ChevronRight, CircleCheck, CircleX, TriangleAlert } from '@/components/icons';
import { BrandIcon, type BrandProvider } from './BrandIcon';
import ChannelAvatar from './ChannelAvatar';
import ChatChannels, { type ChatChannelsData } from './ChatChannels';
import { matchesWhatsapp } from '@/lib/whatsapp';
import { channelAvatar } from '@/lib/channelAvatar';
import { commentsBlocked } from '@/lib/channelReconnect';
import DisconnectChannel from './DisconnectChannel';
import ChannelSwitch from './ChannelSwitch';
import PinBoardPicker from './PinBoardPicker';
import LiPagePicker, { liPersonName } from './LiPagePicker';
import TikTokDefaultsPanel from './TikTokDefaults';
import { TikTokShopRow } from './TikTokShopPicker';
import { ShopSellerRow } from './TikTokShopSeller';
import { OAUTH_PROVIDERS, oauthLabel, type OAuthProvider } from '@/lib/oauth';
import { photoLoginUrl } from '@/lib/ttPhotoLogin';
import { canConnectProvider, type PlanKey } from '@/lib/billing/plans';
import type { ConnectedChannel } from '@/lib/types';
import { useMessages, useT } from '@/lib/i18n/client';
import { channelPostMessages } from '@/lib/i18n/channelPosts';
import { LIST_PROVIDERS as POSTS_PROVIDERS } from '@/lib/channelPosts';
import { fill } from '@/lib/i18n/locales';
import SegmentedPills from '@/components/ui/segmented-pills';
import { clearSetupPicks, readSetupPicks, SETUP_KEY } from '@/lib/setupPicks';

export interface FbPickPage {
  id: string;
  name: string;
  picture?: string;
  ig?: string;
  /** Graph listed the Page but issued no token (no content role). */
  missing?: boolean;
}

export interface GmbPickLocation {
  name: string;
  title: string;
}

export type ProviderId = OAuthProvider | 'bluesky' | 'telegram' | 'discord' | 'wordpress' | 'devto' | 'hashnode' | 'ghost' | 'vk' | 'substack';

// TikTok and TikTok Business are separate tiles here: an instance may have only one of the two apps set up.
export const ORDER: ProviderId[] = [...OAUTH_PROVIDERS.map((p) => p.id), 'bluesky', 'telegram', 'discord', 'substack', 'wordpress', 'devto', 'hashnode', 'ghost', 'vk'];

export const MANUAL: Partial<Record<ProviderId, boolean>> = { bluesky: true, mastodon: true, telegram: true, discord: true, wordpress: true, devto: true, hashnode: true, ghost: true, vk: true, substack: true };

/** Listed but not connectable yet, shows a Soon tag instead of Connect.
 *  gmb: allowlist pending. (LinkedIn is live: Community Management API.) */
export const COMING_SOON: ProviderId[] = ['gmb'];

export function providerLabel(p: ProviderId): string {
  if (p === 'bluesky') return 'Bluesky';
  if (p === 'telegram') return 'Telegram';
  if (p === 'discord') return 'Discord';
  if (p === 'wordpress') return 'WordPress';
  if (p === 'devto') return 'Dev.to';
  if (p === 'hashnode') return 'Hashnode';
  if (p === 'ghost') return 'Ghost';
  if (p === 'vk') return 'VK';
  if (p === 'substack') return 'Substack';
  if (p === 'gmb') return 'Google Business';
  return oauthLabel(p);
}

function accountName(c: ConnectedChannel): string {
  if (c.provider === 'discord') {
    const md = (c.metadata ?? {}) as Record<string, unknown>;
    const guild = typeof md.guildName === 'string' ? md.guildName : '';
    const ch = (c.display_name ?? c.external_id).replace(/^#/, '') || c.external_id;
    return guild ? `${guild} / #${ch}` : `#${ch}`;
  }
  return c.display_name ?? (c.handle ? `@${c.handle}` : c.handle) ?? c.external_id;
}

/** A connection's state as an icon (was a coloured dot). */
function StatusMark({ status }: { status: string }) {
  const bad = status === 'revoked' || status === 'error';
  const Icon = status === 'connected' ? CircleCheck : bad ? CircleX : TriangleAlert;
  const tone = status === 'connected' ? 'text-[#2f8f5b]' : bad ? 'text-[#E60023]' : 'text-[#e6a417]';
  return <Icon className={`h-3.5 w-3.5 shrink-0 ${tone}`} strokeWidth={2.2} aria-label={status} role="img" />;
}

/**
 * Mobile-style Connect list: one row per provider, tap to expand into its
 * accounts. OAuth rows with no accounts connect immediately; otherwise the
 * row expands to account rows (avatar + name + status + remove), the
 * provider's picker (Facebook Pages), and an "add another account" action -
 * the browser sends whichever account is signed in at the provider, so a
 * second account means switching the login there first.
 */
export default function ConnectPanel({
  workspaceId,
  channels,
  fbPick,
  fbOmitted = 0,
  gmbPick,
  status,
  canManage,
  plan,
  setup = [],
  channelPool = null,
  chats = null,
}: {
  /** WhatsApp Business. Null: not open to this person yet. */
  chats?: ChatChannelsData | null;
  /** Channels picked on /start (?setup=a,b): shown first, with progress. */
  setup?: string[];
  /** Shared pool snapshot (p85/p266): stored vs active slots. */
  channelPool?: {
    cap: number | null;
    used: number;
    active_cap?: number | null;
    active_used?: number;
    switch_enabled?: boolean;
    /** Channels paused because the plan allows fewer. */
    plan_paused?: number;
  } | null;
  workspaceId: string;
  channels: ConnectedChannel[];
  /** Revoked (disconnected) rows. Accepted for compatibility, never shown:
   *  a disconnected account is not an expired login and gets no warning. */
  revoked?: ConnectedChannel[];
  /** Facebook Pages waiting for a pick (from ?connect=facebook). */
  fbPick: FbPickPage[] | null;
  /** Pages dropped from the pick cookie because they did not fit. */
  fbOmitted?: number;
  /** GBP locations waiting for a pick (from ?connect=gmb). */
  gmbPick: GmbPickLocation[] | null;
  /** Result banners (from ?connected= / ?error=). */
  status: { connected?: string; already?: string; error?: string };
  /** Owners and admins, they see Remove/disconnect and every connect
   *  action. Ordinary members get a read-only list plus a note. */
  canManage: boolean;
  /** Workspace plan, paywalled providers (X) show an upgrade nudge on free. */
  plan: PlanKey;
}) {
  const [open, setOpen] = useState<ProviderId | null>(
    fbPick ? 'facebook' : gmbPick ? 'gmb' : null,
  );
  const [bskyHandle, setBskyHandle] = useState('');
  const [bskyPass, setBskyPass] = useState('');
  // /start picks: the URL on arrival, localStorage after a connect round-trip
  // (the platform sends people back to /channels?connected=... without it).
  const [picks, setPicks] = useState<string[]>(setup);
  useEffect(() => {
    if (setup.length) {
      try {
        localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
      } catch {}
      return;
    }
    const stored = readSetupPicks().filter((p) => (ORDER as string[]).includes(p));
    if (stored.length) setPicks(stored);
  }, [setup]);
  const finishSetup = () => {
    clearSetupPicks();
    setPicks([]);
    // Onboarding ends with a post, not an empty dashboard (/start/post sends
    // anyone with no live channel back here).
    router.push('/start/post');
  };
  /** channel_id → token is stale (expiry older than 1h). A stale token means
   *  the hourly refresh never landed, the channel is dead even while its
   *  status row still says 'connected'. Refreshed on mount. */
  const [staleIds, setStaleIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const { createClient } = await import('@/lib/supabase/client');
        const sb = createClient();
        const { data } = await sb.rpc('channel_health', { p_workspace_id: workspaceId });
        if (!alive || !Array.isArray(data)) return;
        setStaleIds(
          new Set(
            (data as { channel_id: string; token_stale: boolean }[])
              .filter((r) => r.token_stale)
              .map((r) => r.channel_id),
          ),
        );
      } catch {
        // health is advisory, the status column still drives the badges
      }
    })();
    return () => {
      alive = false;
    };
  }, [workspaceId]);
  /** Dead = worker-marked expired/error, or token stale past the refresh window. */
  const isDead = (c: ConnectedChannel) =>
    c.status === 'expired' || c.status === 'error' || staleIds.has(c.id);
  const [mastodonInstance, setMastodonInstance] = useState('');
  const [tgToken, setTgToken] = useState('');
  const [tgChat, setTgChat] = useState('');
  const [wpSite, setWpSite] = useState('');
  const [wpUser, setWpUser] = useState('');
  const [wpPass, setWpPass] = useState('');
  const [devKey, setDevKey] = useState('');
  const [hnToken, setHnToken] = useState('');
  const [hnPubs, setHnPubs] = useState<{ id: string; title: string; url: string }[]>([]);
  const [hnPub, setHnPub] = useState('');
  const [ghSite, setGhSite] = useState('');
  const [ghKey, setGhKey] = useState('');
  const [vkCommunity, setVkCommunity] = useState('');
  const [vkKey, setVkKey] = useState('');
  const [ssName, setSsName] = useState('');
  const [dcToken, setDcToken] = useState('');
  const [dcGuilds, setDcGuilds] = useState<{ id: string; name: string }[]>([]);
  const [dcGuild, setDcGuild] = useState('');
  const [dcChannels, setDcChannels] = useState<{ id: string; name: string }[]>([]);
  const [dcThreads, setDcThreads] = useState<{ id: string; name: string; parent_id: string; parent_name: string }[]>([]);
  const [dcChannel, setDcChannel] = useState('');
  const [query, setQuery] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncedNote, setSyncedNote] = useState<string | null>(null);
  /** Channels publish; integrations feed the composer. Separate tabs. */
  const [tab, setTab] = useState<'channels' | 'integrations'>('channels');

  /** On-demand health check: worker revalidates every token, avatars refresh,
   *  then we poll a few times while statuses land. */
  async function syncNow() {
    if (!canManage) {
      setErr(t('cnErrSyncManage'));
      return;
    }
    setSyncing(true);
    setErr(null);
    setSyncedNote(null);
    try {
      const r = await fetch('/api/channels/sync', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; queued_refresh?: number; error?: string };
      if (!r.ok || !j.ok) throw new Error(j.error ?? t('cnSyncFail'));
      setSyncedNote(
        fill(t('cnSyncChecking'), { n: j.queued_refresh ?? 0 }),
      );
      for (let i = 0; i < 5; i++) {
        await new Promise((res) => setTimeout(res, 5000));
        announceChannelsChanged();
        router.refresh();
      }
      setSyncedNote(t('cnSyncDone'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnSyncFail'));
    } finally {
      setSyncing(false);
    }
  }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = useMessages();
  const tn = useT(navMessages);
  const tp = useT(channelPostMessages);
  const [picking, setPicking] = useState<string | null>(null);
  /** Facebook manual fallback: Page not returned by /me/accounts. */
  const [fbPageLink, setFbPageLink] = useState('');
  const [fbPageBusy, setFbPageBusy] = useState(false);
  const [fbPageErr, setFbPageErr] = useState<string | null>(null);
  /** A connect navigation is already in flight, swallow extra taps. */
  const [leaving, setLeaving] = useState<ProviderId | null>(null);
  const router = useRouter();

  // Consent happens in a new tab; this tab goes stale while the user is
  // away, so refresh the list whenever they come back to it. A return also
  // means any in-flight connect navigation was abandoned (cancelled in the
  // other tab) or completed elsewhere, either way the tap-lock must reset
  // or every connect button stays dead.
  //
  // Coming back is also when a connect whose answer landed in another browser
  // (the phone's TikTok or Instagram app, p247) gets finished: /api/oauth/resume
  // collects it with this browser's flow cookie and returns where to go.
  useEffect(() => {
    let resuming = false;
    const resume = async () => {
      if (resuming) return;
      resuming = true;
      try {
        const r = await fetch('/api/oauth/resume', { method: 'POST' });
        const j = (await r.json().catch(() => ({}))) as { url?: string };
        if (typeof j.url === 'string' && j.url.startsWith('/')) {
          router.push(j.url);
          announceChannelsChanged();
          router.refresh();
        }
      } catch {
        /* nothing in flight, or offline */
      } finally {
        resuming = false;
      }
    };
    void resume();
    const refresh = () => {
      setLeaving(null);
      announceChannelsChanged();
      router.refresh();
      void resume();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', refresh);
    };
  }, [router]);

  // The consent tab posts its result here and closes itself. Replay what the
  // callback's redirect would have done: banner + list refresh, and for
  // Facebook/GBP the pick cookie it just set opens the picker on this page.
  // BroadcastChannel carries it because the provider's COOP headers can null
  // window.opener; the origin-checked message listener is the older fallback.
  useEffect(() => {
    const apply = (data: unknown) => {
      const msg = data as { type?: string; workspace_id?: string; url?: string } | null;
      if (!msg || msg.type !== 'sosial-oauth') return;
      if (msg.workspace_id && msg.workspace_id !== workspaceId) return;
      setLeaving(null);
      window.focus();
      // `/channels?connected=facebook` normally; a bare `?query` is accepted
      // too so an older callback response can never be swallowed silently.
      const url = typeof msg.url === 'string' ? msg.url : '';
      if (url.startsWith('/')) router.push(url);
      else if (url.startsWith('?')) router.push(`/channels${url}`);
      announceChannelsChanged();
      router.refresh();
    };
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('sosial-oauth');
      bc.onmessage = (e) => apply(e.data);
    } catch {
      bc = null;
    }
    const onMsg = (e: MessageEvent) => {
      if (e.origin === window.location.origin) apply(e.data);
    };
    window.addEventListener('message', onMsg);
    return () => {
      try {
        bc?.close();
      } catch {
        /* already closed */
      }
      window.removeEventListener('message', onMsg);
    };
  }, [router, workspaceId]);

  // A pick can arrive after mount (the consent tab hands it to this live
  // page), so the initial state above is not enough on its own.
  useEffect(() => {
    if (fbPick?.length) setOpen('facebook');
  }, [fbPick]);
  useEffect(() => {
    if (gmbPick?.length) setOpen('gmb');
  }, [gmbPick]);

  const byProvider = (p: string): ConnectedChannel[] =>
    channels.filter((c) => c.provider === p);
  const matchesQuery = (p: ProviderId): boolean => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const list = byProvider(p);
    return (
      providerLabel(p).toLowerCase().includes(q) ||
      list.some((c) =>
        [accountName(c), c.handle ?? '', c.external_id].some((v) => v.toLowerCase().includes(q)),
      )
    );
  };
  // New-account picks from /start come first until the user is done.
  const pickedRank = (p: ProviderId) => (picks.includes(p) ? 1 : 0);
  const ordered: ProviderId[] = [...ORDER].sort((a, b) => {
    // Soon rows always sink to the very bottom, picks first, connected next.
    const soonOf = (p: ProviderId) => (COMING_SOON.includes(p) ? 1 : 0);
    const rank = (p: ProviderId) => (byProvider(p).length > 0 ? 1 : 0);
    return soonOf(a) - soonOf(b) || pickedRank(b) - pickedRank(a) || rank(b) - rank(a);
  });
  const picksDone = picks.filter((p) => byProvider(p as ProviderId).length > 0).length;
  const visible = ordered.filter(matchesQuery);
  const showChats = chats !== null && matchesWhatsapp(chats.whatsapp?.numbers ?? [], query);
  // With the CRM and a channel connected it comes right after the connected
  // ones, where it is seen. Otherwise last: posting channels come first.
  const firstNew = visible.findIndex((p) => byProvider(p).length === 0);
  const chatsAt = showChats && chats?.whatsapp && firstNew > 0 ? firstNew : -1;
  const chatCard = chats && showChats ? <ChatChannels data={chats} canManage={canManage} /> : null;

  const startHref = (p: OAuthProvider, popup = true): string =>
    `/api/oauth/start?provider=${p}&workspace_id=${encodeURIComponent(workspaceId)}${popup ? '&popup=1' : ''}`;

  async function connectBsky() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!bskyHandle.trim()) {
      setErr(t('cnBskyHandleFirst'));
      return;
    }
    if (!bskyPass) {
      setErr(t('cnBskyPass'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/bluesky', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_id: workspaceId, handle: bskyHandle.trim(), app_password: bskyPass }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; already?: boolean; error?: string };
      if (j.already) {
        window.location.href = '/channels?already=bluesky';
        return;
      }
        if (!j.ok) throw new Error(j.error ?? `${t('cnBskyFail')} (${r.status})`);
      window.location.href = '/channels?connected=bluesky';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnBskyFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectMastodon() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!mastodonInstance.trim()) {
      setErr(t('cnMastoInstance'));
      return;
    }
    setBusy(true);
    // Open the tab synchronously in the tap handler, awaiting the
    // registration first would trip popup blockers.
    const tab = window.open('about:blank', '_blank');
    try {
      const r = await fetch('/api/oauth/mastodon-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace_id: workspaceId, instance: mastodonInstance.trim(), popup: !!tab }),
      });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!j.url) throw new Error(j.error ?? t('cnMastoRegister'));
      if (tab) {
        try {
          tab.opener = null;
        } catch {
          /* ours to null until we navigate it away */
        }
        tab.location.href = j.url;
      } else {
        window.location.href = j.url;
      }
    } catch (e) {
      try {
        tab?.close();
      } catch {
        /* already gone */
      }
      setErr(e instanceof Error ? e.message : t('cnMastoRegister'));
      setBusy(false);
    }
  }

  type DcList = {
    guilds?: { id: string; name: string }[];
    channels?: { id: string; name: string }[];
    threads?: { id: string; name: string; parent_id: string; parent_name: string }[];
    error?: string;
  };

  async function dcCall(stage: { guild_id?: string; channel_id?: string }): Promise<DcList> {
    const r = await fetch('/api/oauth/discord', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bot_token: dcToken.trim(), ...stage }),
    });
    const j = (await r.json().catch(() => ({}))) as DcList & { ok?: boolean };
    if (!r.ok || (j as { error?: string }).error) {
      throw new Error((j as { error?: string }).error ?? t('cnDcFail'));
    }
    return j;
  }

  async function loadDcGuilds() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!dcToken.trim()) {
      setErr(t('cnDcToken'));
      return;
    }
    setBusy(true);
    try {
      const j = await dcCall({});
      setDcGuilds(j.guilds ?? []);
      setDcGuild('');
      setDcChannels([]);
      setDcChannel('');
      if (!(j.guilds ?? []).length) setErr(t('cnDcNoServers'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnDcReach'));
    } finally {
      setBusy(false);
    }
  }

  async function loadDcChannels(guildId: string) {
    setDcGuild(guildId);
    setDcChannels([]);
    setDcThreads([]);
    setDcChannel('');
    if (!guildId) return;
    setBusy(true);
    try {
      const j = await dcCall({ guild_id: guildId });
      setDcChannels(j.channels ?? []);
      setDcThreads(j.threads ?? []);
      if (!(j.channels ?? []).length && !(j.threads ?? []).length) setErr(t('cnDcNoChannels'));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnDcList'));
    } finally {
      setBusy(false);
    }
  }

  async function connectDiscord() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!dcChannel) {
      setErr(t('cnDcPick'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/discord', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bot_token: dcToken.trim(), guild_id: dcGuild, channel_id: dcChannel }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnDcFail'));
      window.location.href = '/channels?connected=discord';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnDcFail'));
    } finally {
      setBusy(false);
    }
  }

  type HnList = { publications?: { id: string; title: string; url: string }[]; error?: string };

  async function hnCall(stage: { publication_id?: string }): Promise<HnList> {
    const r = await fetch('/api/oauth/hashnode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pat: hnToken.trim(), ...stage }),
    });
    const j = (await r.json().catch(() => ({}))) as HnList & { ok?: boolean };
    if (!r.ok || (j as { error?: string }).error) {
      throw new Error((j as { error?: string }).error ?? `${t('cnHnFail')} (HTTP ${r.status})`);
    }
    return j;
  }

  async function loadHnPubs() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!hnToken.trim()) {
      setErr(t('cnHnToken'));
      return;
    }
    setBusy(true);
    try {
      const j = await hnCall({});
      setHnPubs(j.publications ?? []);
      setHnPub('');
      if (!(j.publications ?? []).length) {
        setErr(t('cnHnNoPubs'));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnHnReach'));
    } finally {
      setBusy(false);
    }
  }

  async function connectHashnode() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!hnPub) {
      setErr(t('cnHnPick'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/hashnode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pat: hnToken.trim(), publication_id: hnPub }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? `${t('cnHnFail')} (HTTP ${r.status})`);
      window.location.href = '/channels?connected=hashnode';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnHnFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectVk() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!vkCommunity.trim()) {
      setErr(t('cnVkCommunity'));
      return;
    }
    if (!vkKey) {
      setErr(t('cnVkKey'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/vk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ community: vkCommunity.trim(), access_token: vkKey.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnVkFail'));
      window.location.href = '/channels?connected=vk';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnVkFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectSubstack() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!ssName.trim()) {
      setErr(t('cnSsPh'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/substack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: ssName.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnSsFail'));
      window.location.href = '/channels?connected=substack';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnSsFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectGhost() {    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!ghSite.trim()) {
      setErr(t('cnGhostSite'));
      return;
    }
    if (!ghKey) {
      setErr(t('cnGhostKey'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/ghost', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site_url: ghSite.trim(), admin_key: ghKey.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnGhostFail'));
      window.location.href = '/channels?connected=ghost';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnGhostFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectDevto() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!devKey.trim()) {
      setErr(t('cnDevtoKey'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/devto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: devKey.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnDevtoFail'));
      window.location.href = '/channels?connected=devto';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnDevtoFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectWordPress() {
    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!wpSite.trim()) {
      setErr(t('cnWpSite'));
      return;
    }
    if (!wpUser.trim()) {
      setErr(t('cnWpUser'));
      return;
    }
    if (!wpPass) {
      setErr(t('cnWpPass'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/wordpress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          site_url: wpSite.trim(),
          username: wpUser.trim(),
          app_password: wpPass,
        }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnWpFail'));
      window.location.href = '/channels?connected=wordpress';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnWpFail'));
    } finally {
      setBusy(false);
    }
  }

  async function connectTelegram() {    setErr(null);
    if (!canManage) {
      setErr(t('cnErrManage'));
      return;
    }
    if (!tgToken.trim()) {
      setErr(t('cnTgToken'));
      return;
    }
    if (!tgChat.trim()) {
      setErr(t('cnTgChat'));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/oauth/telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bot_token: tgToken.trim(), chat_id: tgChat.trim() }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnTgFail'));
      window.location.href = '/channels?connected=telegram';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnTgFail'));
    } finally {
      setBusy(false);
    }
  }

  async function pickPage(id: string) {
    setErr(null);
    setPicking(id);
    try {
      const r = await fetch('/api/oauth/facebook-finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page_id: id }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; already?: boolean; error?: string };
      if (j.already) {
        window.location.href = '/channels?already=facebook';
        return;
      }
      if (!j.ok) throw new Error(j.error ?? t('cnPageFail'));
      window.location.href = '/channels?connected=facebook';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnPageFail'));
    } finally {
      setPicking(null);
    }
  }

  async function connectPageByLink() {
    setFbPageErr(null);
    setFbPageBusy(true);
    try {
      const r = await fetch('/api/oauth/facebook-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page: fbPageLink }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) throw new Error(j.error ?? t('cnPageFail'));
      window.location.href = '/channels?connected=facebook';
    } catch (e) {
      setFbPageErr(e instanceof Error ? e.message : t('cnPageFail'));
    } finally {
      setFbPageBusy(false);
    }
  }

  async function pickLocation(name: string) {
    setErr(null);
    setPicking(name);
    try {
      const r = await fetch('/api/oauth/gmb-finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location: name }),
      });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; already?: boolean; error?: string };
      if (j.already) {
        window.location.href = '/channels?already=gmb';
        return;
      }
      if (!j.ok) throw new Error(j.error ?? t('cnLocFail'));
      window.location.href = '/channels?connected=gmb';
    } catch (e) {
      setErr(e instanceof Error ? e.message : t('cnLocFail'));
    } finally {
      setPicking(null);
    }
  }

  const subtitle = (p: ProviderId, list: ConnectedChannel[]): string => {    if (list.length === 0) {
      if (p === 'bluesky') return t('cnSubBsky');
      if (p === 'mastodon') return t('cnSubMasto');
      if (p === 'telegram') return t('cnSubTg');
      if (p === 'discord') return t('cnSubDc');
      if (p === 'wordpress') return t('cnSubWp');
      if (p === 'devto') return t('cnSubDevto');
      if (p === 'hashnode') return t('cnSubHn');
      if (p === 'ghost') return t('cnSubGhost');
      if (p === 'vk') return t('cnSubVk');
      if (p === 'substack') return t('cnSubSubstack');
      if (p === 'gmb') return t('cnSubGmb');
      if (p === 'tiktok_business') return t('cnSubTikTokBusiness');
      return t('cnSubTap');
    }
    if (list.length === 1) {
      const one = list[0];
      if (p === 'pinterest') {
        const md = (one.metadata ?? {}) as Record<string, unknown>;
        if (typeof md.pinBoardId !== 'string' || !md.pinBoardId) {
          return `${accountName(one)} · ${t('cnPickBoard')}`;
        }
      }
      return accountName(one);
    }
    return fill(t('cnNAccounts'), { n: list.length });
  };

  const alreadyLabel =
    status.already === 'bluesky'
      ? 'Bluesky'
      : status.already === 'telegram'
        ? 'Telegram'
        : status.already === 'discord'
          ? 'Discord'
          : status.already === 'wordpress'
            ? 'WordPress'
            : status.already === 'devto'
              ? 'Dev.to'
              : status.already === 'hashnode'
                ? 'Hashnode'
                : status.already === 'ghost'
                  ? 'Ghost'
                  : status.already === 'vk'
                    ? 'VK'
                    : status.already === 'substack'
                      ? 'Substack'
                    : status.already
                      ? oauthLabel(status.already)
                      : '';
  const connectedLabel =
    status.connected === 'bluesky'
      ? 'Bluesky'
      : status.connected === 'telegram'
        ? 'Telegram'
        : status.connected === 'discord'
          ? 'Discord'
          : status.connected === 'wordpress'
            ? 'WordPress'
            : status.connected === 'devto'
              ? 'Dev.to'
              : status.connected === 'hashnode'
                ? 'Hashnode'
                : status.connected === 'ghost'
                  ? 'Ghost'
                  : status.connected === 'vk'
                    ? 'VK'
                    : status.connected === 'substack'
                      ? 'Substack'
                    : status.connected
                      ? oauthLabel(status.connected)
                      : '';

  const fbManualForm = (
    <div className="mt-2">
      <p className="text-[11px] leading-relaxed text-muted">{t('cnFbManualNote')}</p>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          value={fbPageLink}
          onChange={(e) => setFbPageLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void connectPageByLink();
          }}
          placeholder={t('cnFbManualPh')}
          aria-label={t('cnFbManualPh')}
          className="field min-w-0 flex-1 !py-2 !text-xs"
          disabled={fbPageBusy}
        />
        <button
          type="button"
          onClick={() => void connectPageByLink()}
          disabled={fbPageBusy || !fbPageLink.trim()}
          className="btn btn-primary btn-sm shrink-0"
        >
          {fbPageBusy ? t('cnConnecting') : t('cnConnect')}
        </button>
      </div>
      {fbPageErr ? (
        <p className="mt-2 rounded-lg bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {fbPageErr}
        </p>
      ) : null}
    </div>
  );

  return (
    <div className="space-y-3 lg:space-y-4">
      {status.connected ? (
        <p className="rounded-xl bg-[#EDF3EC] px-3.5 py-2.5 text-xs font-bold text-[#346538] dark:bg-[#1c2b21] dark:text-[#8fd0a0]">
          {fill(t('cnConnectedOk'), { label: connectedLabel })}
        </p>
      ) : null}
      {status.already ? (
        <p className="rounded-xl bg-accent-soft px-3.5 py-2.5 text-xs font-bold text-accent-ink">
          {fill(t('cnAlready'), { label: alreadyLabel })}
        </p>
      ) : null}
      {status.error ? (
        <p className="rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {status.error}
        </p>
      ) : null}
      {err ? (
        <p className="rounded-xl bg-[#FDEBEC] px-3.5 py-2.5 text-xs font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
          {err}
        </p>
      ) : null}
      {!canManage ? (
        <p className="rounded-xl bg-paper-dim px-3.5 py-2.5 text-xs font-bold text-muted">
          You can see the workspace channels here, but only owners and admins can connect or remove them.
        </p>
      ) : null}

      <SegmentedPills
        tour="channels-tabs"
        ariaLabel={t('cChannels')}
        role="tablist"
        className="w-fit"
        value={tab}
        onChange={setTab}
        options={(['channels', 'integrations'] as const).map((tb) => ({
          value: tb,
          label: tb === 'channels' ? t('cnTabChannels') : t('cnTabIntegrations'),
        }))}
      />

      {channelPool?.plan_paused ? (
        <div role="status" className="rounded-2xl border border-[#E9C766] bg-[#FDF3D7] px-4 py-3 text-sm text-[#6b4b00] dark:border-[#5a4a1c] dark:bg-[#2b2417] dark:text-[#f0c766]">
          {fill(t('cnPlanPaused'), { cap: channelPool.active_cap ?? 0, n: channelPool.plan_paused })}{' '}
          <a href="/billing" className="font-bold underline">{t('blUpgradeWord')}</a>
        </div>
      ) : null}

      {channelPool ? (
        <div className="space-y-0.5">
          <p className="text-xs font-semibold text-muted">
            {channelPool.cap === null
              ? fill(t('cnPoolLineUnlimited'), { used: channelPool.used })
              : channelPool.switch_enabled &&
                  channelPool.active_cap != null &&
                  channelPool.active_cap !== channelPool.cap
                ? fill(t('cnPoolLineActive'), {
                    active: channelPool.active_used ?? 0,
                    activeCap: channelPool.active_cap,
                    used: channelPool.used,
                    cap: channelPool.cap,
                  })
                : fill(t('cnPoolLine'), { used: channelPool.used, cap: channelPool.cap })}
          </p>
          {channelPool.switch_enabled ? (
            <p className="text-[11px] text-muted">{t('cnSwitchHint')}</p>
          ) : null}
        </div>
      ) : null}

      {tab === 'integrations' ? (
        <IntegrationsTab />
      ) : (
      <>
      <div className="mb-3 flex gap-2 lg:mb-0" data-tour="channels-search">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('cnSearchPh')}
          aria-label={t('cnSearchAria')}
          className="field min-w-0 flex-1"
        />
        {canManage ? (
          <button
            type="button"
            onClick={syncNow}
            disabled={syncing}
            className="shrink-0 rounded-full border border-line bg-card px-4 py-2 text-xs font-bold text-soft transition hover:bg-paper disabled:opacity-50"
          >
            {syncing ? t('cnChecking') : t('cnSync')}
          </button>
        ) : null}
      </div>
      {picks.length ? (
        <div className="mb-4 rounded-2xl border border-line bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-extrabold tracking-tight">
                {picksDone >= picks.length ? t('cnSetupDone') : fill(t('cnSetupProgress'), { done: picksDone, n: picks.length })}
              </p>
              <p className="mt-0.5 text-xs text-muted">{t('cnSetupHint')}</p>
            </div>
            <button type="button" onClick={finishSetup} className={`btn btn-sm ${picksDone >= picks.length ? 'btn-primary' : 'btn-ghost'}`}>
              {picksDone >= picks.length ? t('cnSetupDash') : t('cnSetupLater')}
            </button>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface" aria-hidden="true">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round((picksDone / picks.length) * 100)}%` }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {picks.map((p) => {
              const done = byProvider(p as ProviderId).length > 0;
              return (
                <span
                  key={p}
                  className={`inline-flex items-center gap-1.5 rounded-full py-1 pr-2.5 pl-1 text-[11px] font-bold ${done ? 'bg-accent-soft text-ink' : 'bg-surface text-muted'}`}
                >
                  <BrandIcon provider={p as BrandProvider} className="h-5 w-5" />
                  {providerLabel(p as ProviderId)}
                  {done ? <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
      {syncedNote ? (
        <p className="mb-3 rounded-xl bg-paper-dim px-3.5 py-2 text-xs font-bold text-muted">{syncedNote}</p>
      ) : null}
      {/* Web: tiles, left to right, two across: working accounts first, then
          what can still be added (mobile keeps its list). A tile opens downward inside its own column, so its accounts
          read as a short card instead of a page-wide strip; items-start keeps
          the tiles beside it their own height. */}
      <section aria-label={t('cnTabChannels')} className="grid items-start gap-3 sm:grid-cols-2">
        {visible.length === 0 && !showChats ? (
          <p className="col-span-full rounded-2xl border border-line bg-card px-4 py-6 text-center text-sm text-muted">
            {fill(t('cnNoMatch'), { q: query.trim() })}
          </p>
        ) : null}
        {visible.map((p, i) => {
          const list = byProvider(p);
          const hasAny = list.length > 0;
          // Computers name the two halves; `ordered` already puts connected networks first.
          const starts = i === 0 || hasAny !== byProvider(visible[i - 1]).length > 0;
          const hasProblem =
            list.some((c) => isDead(c) || commentsBlocked(c.metadata));
          const expanded = open === p;
          const manual = MANUAL[p] === true;
          const soon = COMING_SOON.includes(p);
          const label = providerLabel(p);
          const pinMd = (list[0]?.metadata ?? {}) as Record<string, unknown>;

          const onRow = () => {
            // Coming soon: expand to the note, never start OAuth.
            if (soon) {
              setOpen(expanded ? null : p);
              return;
            }
            // Paywalled providers on free: go straight to Billing to upgrade
            // instead of opening OAuth (the server route enforces the same
            // rule, so this only saves a dead end).
            if (!manual && !hasAny && !canConnectProvider(plan, p)) {
              router.push('/billing');
              return;
            }
            // No accounts yet on an OAuth provider: consent opens in a new
            // tab so this page keeps its place. Members can't start connects.
            if (!manual && !hasAny) {
              if (!canManage) {
                setErr(t('cnErrManage'));
                return;
              }
              if (leaving) return;
              setLeaving(p);
              // Consent in its own tab, this list keeps its place. Claim the
              // blank tab synchronously (awaiting work first would trip the
              // popup blocker) and sever the opener before the provider page
              // can reach back. The callback posts the result to the opener
              // over BroadcastChannel, so nothing here needs window.opener.
              const tab = window.open('about:blank', '_blank');
              if (!tab) {
                // Blocked: run the same flow in this tab with the plain redirect.
                window.location.href = startHref(p as OAuthProvider, false);
                return;
              }
              try {
                tab.opener = null;
              } catch {
                /* ours to null until we navigate it away */
              }
              tab.location.href = startHref(p as OAuthProvider);
              return;
            }
            setOpen(expanded ? null : p);
          };

          return (
            <Fragment key={p}>
            {i === chatsAt ? chatCard : null}
            {starts ? (
              <h2 className={`col-span-full text-sm font-medium lg:block ${i === chatsAt ? 'max-lg:mt-4' : 'hidden'} ${i ? 'lg:mt-6' : 'lg:mt-2'}`}>
                {tn(hasAny ? 'connected' : 'addChannel')}
              </h2>
            ) : null}
            <div
              data-tour={i === 0 ? 'channels-tile' : undefined}
              className={`overflow-hidden rounded-2xl border bg-card transition ${
                expanded
                  ? 'border-ink/25 shadow-sm'
                  : hasAny
                    ? 'border-line max-lg:hover:-translate-y-0.5 max-lg:hover:border-ink/20 max-lg:hover:shadow-sm'
                    : 'border-dashed border-line lg:!border-transparent max-lg:hover:-translate-y-0.5 max-lg:hover:border-ink/20 max-lg:hover:shadow-sm'
              }`}
            >
              <button
                type="button"
                onClick={onRow}
                aria-expanded={expanded}
                className="flex w-full items-center gap-3 p-4 text-left transition hover:bg-paper/60"
              >
                <span className="flex shrink-0 items-start">
                  <BrandIcon provider={p as BrandProvider} className="h-11 w-11" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-extrabold tracking-tight">{label}</span>
                    {hasProblem ? (
                      <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-[#8a6100] dark:text-[#e6a417]" />
                    ) : null}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted">
                    {subtitle(p, list)}
                  </span>
                </span>
                {hasAny || manual ? (
                  <span className="flex shrink-0 items-center gap-1 text-[12px] font-bold text-muted">
                    {hasAny ? t('cnManage') : t('cnConnect')}
                    <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                  </span>
                ) : soon ? (
                  <span className="shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-[11px] font-bold text-accent-ink">{t('cnSoon')}</span>
                ) : !canConnectProvider(plan, p) ? (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[11px] font-bold text-paper" title={t('cnNeedsPlan')}>
                    {t('cnUpgradePlan')}
                    <ChevronRight aria-hidden="true" className="h-3 w-3" />
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1 text-[12px] font-bold text-accent-ink" title={t('cnOpensNewTab')}>
                    {t('cnConnect')}
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
                  </span>
                )}
              </button>

              {expanded ? (
                <div className="space-y-2 px-4 pb-4">
                  {list.map((c) => (
                    <div key={c.id} className="rounded-xl bg-surface/60 px-2.5 py-2">
                      {/* Computers: one line, with the actions level with the
                          name. Phones: the actions sit on their own line. */}
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 lg:min-h-9 lg:flex-nowrap">
                        <ChannelAvatar
                          provider={c.provider}
                          avatar={channelAvatar(c.metadata)}
                          size={30}
                          badge={list.length > 1}
                        />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{accountName(c)}</span>
                        {isDead(c) ? (
                          <span
                            className="flex shrink-0 items-center gap-1 rounded-full bg-[#FDF3D7] px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-[#8a6100] dark:bg-[#2b2417] dark:text-[#e6a417]"
                            title={c.last_error ?? t('cnSessionExpired')}
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            {t('cnReconnect')}
                          </span>
                        ) : c.status === 'inactive' ? (
                          <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-muted">
                            {t('cnInactive')}
                          </span>
                        ) : (
                          <span className={canManage && channelPool?.switch_enabled ? 'contents lg:hidden' : 'contents'}>
                            <StatusMark status={c.status} />
                          </span>
                        )}
                      {canManage || (c.status === 'connected' && POSTS_PROVIDERS.has(c.provider)) ? (
                        <div className="flex w-full items-center justify-end gap-2 pl-[40px] lg:w-auto lg:shrink-0 lg:gap-1.5 lg:pl-0">
                          {c.status === 'connected' && POSTS_PROVIDERS.has(c.provider) ? (
                            <a
                              href={`/channels/posts?channel=${encodeURIComponent(c.id)}`}
                              className="rounded-full px-2.5 py-1 text-[11px] font-bold text-accent-ink transition hover:bg-accent-soft"
                            >
                              {tp('postsLink')}
                            </a>
                          ) : null}
                          {canManage &&
                          channelPool?.switch_enabled &&
                          (c.status === 'connected' || c.status === 'inactive') ? (
                            <ChannelSwitch
                              channelId={c.id}
                              active={c.status === 'connected'}
                              label={accountName(c)}
                              disabled={
                                c.status === 'inactive' &&
                                channelPool.active_cap != null &&
                                (channelPool.active_used ?? 0) >= channelPool.active_cap
                              }
                              disabledReason={t('wcCapReached')}
                            />
                          ) : null}
                          {canManage ? (
                            <DisconnectChannel
                              workspaceId={workspaceId}
                              provider={c.provider}
                              externalId={c.external_id}
                              label={accountName(c)}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      </div>
                      {isDead(c) ? (
                        <p className="mt-1 truncate pl-[40px] pr-2 text-[11px] text-[#8a6100] dark:text-[#e6a417]" title={c.last_error ?? undefined}>
                          {c.last_error ?? t('cnSessionExpired')}
                        </p>
                      ) : commentsBlocked(c.metadata) ? (
                        <div className="mt-1 flex items-start gap-2 pl-[40px] pr-2">
                          <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-[#8a6100] dark:text-[#e6a417]">
                            {t('cnCommentsBlocked')}
                          </p>
                          {canManage && !manual ? (
                            <a
                              href={startHref(p as OAuthProvider)}
                              target="_blank"
                              rel="noopener"
                              onClick={(e) => {
                                if (leaving) e.preventDefault();
                                else setLeaving(p);
                              }}
                              aria-disabled={leaving !== null}
                              className={`shrink-0 text-[12px] font-bold text-accent-ink ${leaving ? 'pointer-events-none opacity-50' : ''}`}
                            >
                              {leaving === p ? t('cnOpening') : t('cnReconnect')}
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))}

                  {p === 'bluesky' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnBskyNote')}
                      </p>
                      <input
                        value={bskyHandle}
                        onChange={(e) => setBskyHandle(e.target.value.trim())}
                        placeholder={t('cnBskyHandlePh')}
                        autoComplete="username"
                        spellCheck={false}
                        aria-label={t('cnBskyHandleAria')}
                        className="field !text-xs"
                      />
                      <p className="px-1 text-[10px] leading-relaxed text-faint">{t('cnBskyOk')}</p>
                      <input
                        value={bskyPass}
                        onChange={(e) => setBskyPass(e.target.value)}
                        placeholder={t('cnBskyPassPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnBskyPassAria')}
                        className="field !text-xs"
                      />
                      <button type="button" onClick={connectBsky} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnConnecting') : hasAny ? t('cnAddAccount') : t('cnConnectBsky')}
                      </button>
                    </div>
                  ) : null}
                  {p === 'mastodon' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnMastoNote')}
                      </p>
                      <input
                        value={mastodonInstance}
                        onChange={(e) => setMastodonInstance(e.target.value)}
                        placeholder={t('cnMastoPh')}
                        autoComplete="username"
                        aria-label={t('cnMastoAria')}
                        className="field !text-xs"
                      />
                      <button type="button" onClick={connectMastodon} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnRegistering') : hasAny ? t('cnAddAccount') : t('cnConnectMasto')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'discord' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-muted">
                        <li>
                          Create an app in the{' '}
                          <a href="https://discord.com/developers/home" target="_blank" rel="noopener" className="font-bold text-accent-ink hover:underline">
                            Discord Developer Portal
                          </a>{' '}
                          {t('cnDcStep1b')}
                        </li>
                        <li>{t('cnDcStep2')}</li>
                        <li>{t('cnDcStep3')}</li>
                      </ol>
                      <input
                        value={dcToken}
                        onChange={(e) => {
                          setDcToken(e.target.value);
                          setDcGuilds([]);
                          setDcGuild('');
                          setDcChannels([]);
                          setDcChannel('');
                        }}
                        placeholder={t('cnDcTokenPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnDcTokenAria')}
                        className="field !text-xs"
                      />
                      {dcGuilds.length === 0 ? (
                        <button type="button" onClick={loadDcGuilds} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                          {busy ? t('cnDcAsking') : t('cnDcListBtn')}
                        </button>
                      ) : (
                        <>
                          <select
                            value={dcGuild}
                            onChange={(e) => loadDcChannels(e.target.value)}
                            aria-label={t('cnDcServerAria')}
                            className="field !text-xs"
                          >
                            <option value="">{t('cnPickServer')}</option>
                            {dcGuilds.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                          {dcChannels.length > 0 || dcThreads.length > 0 ? (
                            <select
                              value={dcChannel}
                              onChange={(e) => setDcChannel(e.target.value)}
                              aria-label={t('cnDcChannelAria')}
                              className="field !text-xs"
                            >
                              <option value="">{t('cnPickChannel')}</option>
                              {dcChannels.length > 0 ? (
                                <optgroup label={t('cnOptChannels')}>
                                  {dcChannels.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      #{c.name}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : null}
                              {dcThreads.length > 0 ? (
                                <optgroup label={t('cnOptThreads')}>
                                  {dcThreads.map((dt) => (
                                    <option key={dt.id} value={dt.id}>
                                      #{dt.parent_name || t('cnThreadWord')} › {dt.name}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : null}
                            </select>
                          ) : null}
                          <button type="button" onClick={connectDiscord} disabled={busy || !dcChannel} className="btn btn-primary w-full !py-2 !text-xs">
                            {busy ? t('cnConnecting') : hasAny ? t('cnAddChannel') : t('cnConnectDc')}
                          </button>
                          {err ? (
                            <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                              {err}
                            </p>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}

                  {p === 'ghost' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnGhostNote')}
                      </p>
                      <input
                        value={ghSite}
                        onChange={(e) => setGhSite(e.target.value)}
                        placeholder={t('cnSitePh')}
                        inputMode="url"
                        autoComplete="url"
                        aria-label={t('cnGhostSiteAria')}
                        className="field !text-xs"
                      />
                      <input
                        value={ghKey}
                        onChange={(e) => setGhKey(e.target.value)}
                        placeholder={t('cnGhostKeyPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnGhostKeyAria')}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectGhost} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnCheckingSite') : hasAny ? t('cnAddSite') : t('cnConnectGhost')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'substack' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">{t('cnSsNote')}</p>
                      <input
                        value={ssName}
                        onChange={(e) => setSsName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !busy) void connectSubstack();
                        }}
                        placeholder={t('cnSsPh')}
                        aria-label={t('cnSsPh')}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectSubstack} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnConnecting') : t('cnSsConnect')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'vk' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnVkNote')}
                      </p>
                      <input
                        value={vkCommunity}
                        onChange={(e) => setVkCommunity(e.target.value)}
                        placeholder={t('cnVkPh')}
                        autoComplete="url"
                        aria-label={t('cnVkAria')}
                        className="field !text-xs"
                      />
                      <input
                        value={vkKey}
                        onChange={(e) => setVkKey(e.target.value)}
                        placeholder={t('cnVkKeyPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnVkKeyAria')}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectVk} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnAskingVk') : hasAny ? t('cnAddCommunity') : t('cnConnectVk')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'hashnode' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnHnNote')}
                      </p>
                      <p className="text-[11px] font-bold leading-relaxed text-ink">
                        {t('cnHnPro')}
                      </p>
                      <input
                        value={hnToken}
                        onChange={(e) => {
                          setHnToken(e.target.value);
                          setHnPubs([]);
                          setHnPub('');
                        }}
                        placeholder={t('cnHnTokenPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnHnTokenAria')}
                        className="field !text-xs"
                      />
                      {hnPubs.length === 0 ? (
                        <button type="button" onClick={loadHnPubs} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                          {busy ? t('cnAskingHn') : t('cnListPubs')}
                        </button>
                      ) : (
                        <>
                          <select
                            value={hnPub}
                            onChange={(e) => setHnPub(e.target.value)}
                            aria-label={t('cnHnPubAria')}
                            className="field !text-xs"
                          >
                            <option value="">{t('cnPickPub')}</option>
                            {hnPubs.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.title}
                              </option>
                            ))}
                          </select>
                          <button type="button" onClick={connectHashnode} disabled={busy || !hnPub} className="btn btn-primary w-full !py-2 !text-xs">
                            {busy ? t('cnConnecting') : hasAny ? t('cnAddPub') : t('cnConnectHn')}
                          </button>
                          {err ? (
                            <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                              {err}
                            </p>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : null}

                  {p === 'devto' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnDevtoNote')}
                      </p>
                      <input
                        value={devKey}
                        onChange={(e) => setDevKey(e.target.value)}
                        placeholder={t('cnDevtoKeyPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnDevtoKeyAria')}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectDevto} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnCheckingDevto') : hasAny ? t('cnAddAccount') : t('cnConnectDevto')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'wordpress' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnWpNote')}
                      </p>
                      <input
                        value={wpSite}
                        onChange={(e) => setWpSite(e.target.value)}
                        placeholder={t('cnSitePh')}
                        inputMode="url"
                        autoComplete="url"
                        aria-label={t('cnWpSiteAria')}
                        className="field !text-xs"
                      />
                      <input
                        value={wpUser}
                        onChange={(e) => setWpUser(e.target.value)}
                        placeholder={t('cnUsernamePh')}
                        autoComplete="username"
                        aria-label={t('cnWpUserAria')}
                        className="field !text-xs"
                      />
                      <input
                        value={wpPass}
                        onChange={(e) => setWpPass(e.target.value)}
                        placeholder={t('cnWpPassPh')}
                        type="password"
                        autoComplete="new-password"
                        aria-label={t('cnWpPassAria')}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectWordPress} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnCheckingSite') : hasAny ? t('cnAddSite') : t('cnConnectWp')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'telegram' ? (
                    <div className="space-y-2 rounded-xl border border-line bg-paper p-3">
                      <p className="text-[11px] leading-relaxed text-muted">
                        {t('cnTgNote')}
                      </p>
                      <input
                        value={tgToken}
                        onChange={(e) => setTgToken(e.target.value)}
                        placeholder={t('cnTgTokenPh')}
                        aria-label={t('cnTgTokenAria')}
                        className="field !text-xs"
                      />
                      <input
                        value={tgChat}
                        onChange={(e) => setTgChat(e.target.value)}
                        placeholder={t('cnTgChatPh')}
                        aria-label={t('cnTgChatAria')}
                        className="field !text-xs"
                      />
                      {err ? (
                        <p className="rounded-xl bg-[#FDEBEC] px-3 py-2 text-[11px] font-bold text-[#9F2F2D] dark:bg-[#2c1b1b] dark:text-[#f2a8a8]">
                          {err}
                        </p>
                      ) : null}
                      <button type="button" onClick={connectTelegram} disabled={busy} className="btn btn-primary w-full !py-2 !text-xs">
                        {busy ? t('cnCheckingTg') : hasAny ? t('cnAddBot') : t('cnConnectTg')}
                      </button>
                    </div>
                  ) : null}

                  {p === 'facebook' && fbPick ? (
                    <div className="space-y-1.5 rounded-xl border border-accent bg-accent-soft/40 p-3">
                      <p className="text-xs font-bold">{fbPick.length ? t('cnPickFbPage') : t('cnFbNoPagesTitle')}</p>
                      {fbPick.length ? <p className="-mt-1 text-[11px] text-muted">{t('cnFbPageNote')}</p> : null}
                      {fbPick.length ? (
                        <>
                          {fbPick.map((pg) => (
                            <div
                              key={pg.id}
                              className={`flex items-center gap-2.5 rounded-xl border border-line bg-card px-3 py-2 ${pg.missing ? 'opacity-60' : ''}`}
                            >
                              <ChannelAvatar
                                provider="facebook"
                                avatar={pg.picture ?? `/api/oauth/fb-page-avatar?page_id=${encodeURIComponent(pg.id)}`}
                                size={32}
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-bold">{pg.name}</span>
                                {pg.missing ? (
                                  <span className="block text-[11px] text-muted">{t('cnFbNoToken')}</span>
                                ) : pg.ig ? (
                                  <span className="block truncate text-[11px] text-muted">{pg.ig} {t('cnOnInstagram')}</span>
                                ) : null}
                              </span>
                              {pg.missing ? null : (
                                <button
                                  type="button"
                                  onClick={() => pickPage(pg.id)}
                                  disabled={picking !== null || !canManage}
                                  className="btn btn-primary shrink-0 !px-3.5 !py-1.5 !text-xs"
                                >
                                  {picking === pg.id ? t('cnConnecting') : t('cnConnect')}
                                </button>
                              )}
                            </div>
                          ))}
                          {fbOmitted > 0 ? (
                            <p className="text-[11px] text-muted">{fill(t('cnFbOmitted'), { n: fbOmitted })}</p>
                          ) : null}
                          <details className="mt-1">
                            <summary className="cursor-pointer list-none text-[11px] font-bold text-accent [&::-webkit-details-marker]:hidden">
                              {t('cnFbManual')}
                            </summary>
                            {fbManualForm}
                          </details>
                        </>
                      ) : (
                        // Facebook handed back no Pages: say why (usually no
                        // Page ticked in Meta's dialog, or only a personal
                        // profile) and offer the two ways out, then the link
                        // form for Business Portfolio Pages.
                        <>
                          <p className="-mt-1 text-[11px] leading-relaxed text-muted">{t('cnFbNoPagesWhy')}</p>
                          <ol className="list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-muted">
                            <li>{t('cnFbNoPages1')}</li>
                            <li>{t('cnFbNoPages2')}</li>
                            <li>{t('cnFbNoPages3')}</li>
                          </ol>
                          {canManage ? (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <a
                                href={startHref('facebook')}
                                target="_blank"
                                rel="noopener"
                                onClick={(e) => {
                                  if (leaving) e.preventDefault();
                                  else setLeaving('facebook');
                                }}
                                aria-disabled={leaving !== null}
                                className={`btn btn-primary btn-sm ${leaving ? 'pointer-events-none opacity-50' : ''}`}
                              >
                                {leaving === 'facebook' ? t('cnOpening') : t('cnFbAgain')}
                              </a>
                              <a
                                href="https://www.facebook.com/pages/create"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn btn-ghost btn-sm"
                              >
                                {t('cnFbCreatePage')}
                              </a>
                            </div>
                          ) : null}
                          {fbManualForm}
                        </>
                      )}
                    </div>
                  ) : null}

                  {p === 'gmb' && gmbPick ? (
                    <div className="space-y-1.5 rounded-xl border border-accent bg-accent-soft/40 p-3">
                      <p className="text-xs font-bold">{t('cnPickGmb')}</p>
                      <p className="-mt-1 text-[11px] text-muted">
                        {t('cnGmbNote')}
                      </p>
                      {gmbPick.map((l) => (
                        <div key={l.name} className="flex items-center gap-2.5 rounded-xl border border-line bg-card px-3 py-2">
                          <BrandIcon provider="gmb" className="h-8 w-8" />
                          <span className="min-w-0 flex-1 truncate text-sm font-bold">{l.title}</span>
                          <button
                            type="button"
                            onClick={() => pickLocation(l.name)}
                            disabled={picking !== null || !canManage}
                            className="btn btn-primary shrink-0 !px-3.5 !py-1.5 !text-xs"
                          >
                            {picking === l.name ? t('cnConnecting') : t('cnConnect')}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {(p === 'tiktok' || p === 'tiktok_business') && hasAny
                    ? list.map((c) => (
                        <div key={c.id}>
                          {c.provider === 'tiktok_business' && c.metadata?.ttPhotoLogin !== true && canManage ? (
                            <p className="mb-1 rounded-xl bg-paper px-3 py-2 text-[11px] leading-relaxed text-muted">
                              {fill(t('cnTtPhotoStep'), { who: accountName(c) })}{' '}
                              <a href={photoLoginUrl(c) + '&popup=1'} target="_blank" rel="noopener" className="font-bold text-accent-ink">
                                {t('cnTtPhotoStepGo')}
                              </a>
                            </p>
                          ) : null}
                          <TikTokShopRow channelId={c.id} />
                          <TikTokDefaultsPanel workspaceId={workspaceId} channel={c} canManage={canManage} />
                        </div>
                      ))
                    : null}
                  {(p === 'tiktok' || p === 'tiktok_business') && hasAny ? <ShopSellerRow workspaceId={workspaceId} /> : null}

                  {p === 'linkedin' && hasAny
                    ? list.map((c) => {
                        const md = (c.metadata ?? {}) as Record<string, unknown>;
                        return (
                          <LiPagePicker
                            key={c.id}
                            workspaceId={workspaceId}
                            channelId={c.id}
                            personName={liPersonName(c.display_name, md)}
                            currentOrgId={typeof md.liOrgId === 'string' ? md.liOrgId : undefined}
                            currentOrgName={typeof md.liOrgName === 'string' ? md.liOrgName : undefined}
                            canManage={canManage}
                          />
                        );
                      })
                    : null}

                  {p === 'pinterest' && hasAny ? (
                    <PinBoardPicker
                      workspaceId={workspaceId}
                      channelId={list[0].id}
                      currentBoardId={typeof pinMd.pinBoardId === 'string' ? pinMd.pinBoardId : undefined}
                      currentBoardName={typeof pinMd.pinBoardName === 'string' ? pinMd.pinBoardName : undefined}
                      canManage={canManage}
                    />
                  ) : null}

                  {!manual ? (
                    soon ? (
                    <div className="rounded-xl bg-paper px-3 py-2.5">
                      <p className="text-center text-[11px] leading-relaxed text-muted">
                        {p === 'gmb'
                          ? t('cnGmbSoon')
                          : fill(t('cnInReview'), { label: providerLabel(p) })}
                      </p>
                    </div>
                    ) : canManage ? (
                    <div className="rounded-xl bg-paper px-3 py-2.5">
                      <a
                        href={startHref(p as OAuthProvider)}
                        target="_blank"
                        rel="noopener"
                        onClick={(e) => {
                          if (leaving) e.preventDefault();
                          else setLeaving(p);
                        }}
                        aria-disabled={leaving !== null}
                        className={`block text-center text-[13px] font-bold text-accent-ink ${leaving ? 'pointer-events-none opacity-50' : ''}`}
                      >
                        {leaving === p ? t('cnOpening') : hasAny ? fill(t('cnAddAnother'), { label }) : fill(t('cnConnectLabel'), { label })}
                      </a>
                      {hasAny ? (
                        // Folded: the full paragraph made every open tile tall.
                        <details className="group mt-1 text-center">
                          <summary className="cursor-pointer list-none text-[11px] font-semibold text-faint hover:text-muted [&::-webkit-details-marker]:hidden">
                            {t('cnSwitchHow')}
                          </summary>
                          <p className="mt-1 text-[11px] leading-relaxed text-faint">
                            {fill(t('cnSwitchNote'), { label })}
                            {p === 'tiktok' ? t('cnTikTokNote') : null}
                            {p === 'tiktok_business' ? t('cnTikTokBusinessNote') : null}
                          </p>
                        </details>
                      ) : null}
                    </div>
                    ) : !hasAny ? (
                      <p className="rounded-xl bg-paper px-3 py-2.5 text-center text-[11px] font-bold text-muted">{t('cnErrManage')}</p>
                    ) : null
                  ) : null}
                </div>
              ) : null}
            </div>
            </Fragment>
          );
        })}
      </section>
      {chatsAt < 0 ? chatCard : null}
      </>
      )}
    </div>
  );
}
