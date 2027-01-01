import type { SupabaseClient } from '@supabase/supabase-js';
import { ALL_PROVIDERS, formatList, isMultiFormat, isPublishableProvider } from './providers';
import { assertQueueLeadTime } from './queue';
import { VK_NO_MEDIA } from './compat';
import { missingPhotoLogin, photoLoginRefusal } from './ttPhotoLogin';
import { uploadMedia } from './mediaUpload';
import type { ConnectedChannel, MediaAssetRow, PostMediaRow, PostWithTargets, WorkspaceInfo } from './types';

/** Ordered media + targets for every post in a workspace (RLS-scoped).
 *  Media bytes live in a private store, so each asset gets a short-lived
 *  signed URL for previews. R2 assets are signed through the `media` edge
 *  function; legacy Supabase assets through Storage, a post can mix both. */
/**
 * Every post of the workspace with targets, media rows and approvals.
 * sign=false skips minting media URLs: the Post list signs only the page on
 * screen (signAssetUrls from the browser) instead of every asset in the
 * library on each load, which is what made the page slow to open.
 */
export async function fetchPosts(
  sb: SupabaseClient,
  workspaceId: string,
  opts: { sign?: boolean } = {},
): Promise<PostWithTargets[]> {
  const { data, error } = await sb
    .from('posts')
    .select(
      '*, post_targets(*), post_media(position, media_assets(id, workspace_id, storage_path, thumb_path, storage_backend, kind, mime_type, byte_size, width, height, duration_ms, status)), approvals(id, status, comment, created_at, decided_at)',
    )
    .eq('workspace_id', workspaceId)
    .order('scheduled_at', { ascending: true, nullsFirst: false });
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as unknown as PostWithTargets[];
  if (opts.sign === false) return rows;

  const assets: MediaAssetRow[] = [];
  for (const p of rows) {
    for (const m of p.post_media ?? []) {
      if (m.media_assets) assets.push(m.media_assets);
    }
  }
  await signAssetUrls(sb, assets);
  return rows;
}

/** Fill signed_url/thumb_url on media assets (Supabase bucket + R2 edge sign).
 *  Shared by fetchPosts and fetchMediaForPosts, same rules, one place. */
export async function signAssetUrls(sb: SupabaseClient, assets: MediaAssetRow[]): Promise<void> {
  const supabasePaths = new Set<string>();
  const r2Paths = new Set<string>();
  for (const a of assets) {
    if (!a?.storage_path) continue;
    if (a.storage_backend === 'r2') {
      r2Paths.add(a.storage_path);
      if (a.thumb_path) r2Paths.add(a.thumb_path);
    } else {
      supabasePaths.add(a.storage_path);
      if (a.thumb_path) supabasePaths.add(a.thumb_path);
    }
  }

  // The media edge function rejects more than 100 items in one call; chunk so
  // a workspace with many assets still gets previews instead of none at all.
  // Batches run side by side so a big library costs one round trip, not ten.
  const SIGN_BATCH = 100;
  const signed = new Map<string, string>();
  const batches = (list: string[]) => {
    const out: string[][] = [];
    for (let i = 0; i < list.length; i += SIGN_BATCH) out.push(list.slice(i, i + SIGN_BATCH));
    return out;
  };
  await Promise.all([
    ...batches([...supabasePaths]).map(async (batch) => {
      try {
        const { data: urls } = await sb.storage.from('post-media').createSignedUrls(batch, 3600);
        for (const s of (urls ?? []) as { path: string; signedUrl: string | null }[]) {
          if (s.signedUrl) signed.set(s.path, s.signedUrl);
        }
      } catch {
        // Best-effort, as below.
      }
    }),
    ...batches([...r2Paths]).map(async (batch) => {
      try {
        const { data: res, error: signErr } = await sb.functions.invoke('media', {
          body: { action: 'sign', items: batch.map((path) => ({ path, bucket: 'post-media' })), expiresIn: 3600 },
        });
        if (!signErr && res && !(res as { error?: string }).error) {
          const urls = (res as { urls: string[] }).urls ?? [];
          batch.forEach((path, j) => {
            if (urls[j]) signed.set(path, urls[j]);
          });
        }
      } catch {
        // Preview signing is best-effort; the list still renders without thumbs.
      }
    }),
  ]);

  for (const a of assets) {
    if (!a) continue;
    a.signed_url = signed.get(a.storage_path);
    a.thumb_url = a.thumb_path ? signed.get(a.thumb_path) : undefined;
  }
}

export async function fetchPostsLite(sb: SupabaseClient, workspaceId: string): Promise<PostWithTargets[]> {
  const { data, error } = await sb
    .from('posts')
    .select('*, post_targets(*), approvals(id, status, comment, created_at, decided_at)')
    .eq('workspace_id', workspaceId)
    .order('scheduled_at', { ascending: true, nullsFirst: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as PostWithTargets[];
}

/** Signed media assets for a handful of posts (dashboard carousel).
 *  Scoped to the given ids so the dashboard doesn't sign the whole library. */
export async function fetchMediaForPosts(
  sb: SupabaseClient,
  workspaceId: string,
  postIds: string[],
): Promise<Record<string, MediaAssetRow[]>> {
  const out: Record<string, MediaAssetRow[]> = {};
  if (postIds.length === 0) return out;
  // The ids travel in the URL (`id=in.(...)`). Past ~300 of them the URL tops
  // the proxy's limit and Cloudflare answers 520, which the client retries
  // with backoff: the calendar (every post in the workspace) then hung for
  // minutes and died. 100 ids keep each URL near 4 KB.
  const ID_BATCH = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < postIds.length; i += ID_BATCH) chunks.push(postIds.slice(i, i + ID_BATCH));
  const results = await Promise.all(
    chunks.map((ids) =>
      sb
        .from('posts')
        .select(
          'id, post_media(position, media_assets(id, workspace_id, storage_path, thumb_path, storage_backend, kind, mime_type, byte_size, width, height, duration_ms, status))',
        )
        .eq('workspace_id', workspaceId)
        .in('id', ids)
        .order('position', { referencedTable: 'post_media', ascending: true }),
    ),
  );
  const rows = results.flatMap(({ data, error }) => (error ? [] : (data ?? [])));
  const assets: MediaAssetRow[] = [];
  for (const row of rows as unknown as { id: string; post_media: PostMediaRow[] }[]) {
    const list = [...(row.post_media ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((m) => m.media_assets)
      .filter((m): m is MediaAssetRow => Boolean(m));
    out[row.id] = list;
    assets.push(...list);
  }
  await signAssetUrls(sb, assets);
  return out;
}

/** Exact columns the app reads, nothing outside ConnectedChannel. */
const CHANNEL_COLUMNS =
  'id, workspace_id, provider, external_id, display_name, handle, instance_url, status, metadata, last_error';

/** Canonical provider order (matches the channels page grouping). */
const PROVIDER_ORDER = new Map<string, number>(ALL_PROVIDERS.map((p, i) => [p, i]));

function orderChannels(rows: ConnectedChannel[]): ConnectedChannel[] {
  return [...rows].sort(
    (a, b) =>
      (PROVIDER_ORDER.get(a.provider) ?? 99) - (PROVIDER_ORDER.get(b.provider) ?? 99) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

const postable = (rows: unknown): ConnectedChannel[] =>
  orderChannels((rows ?? []) as ConnectedChannel[]).filter((c) => isPublishableProvider(c.provider));

/** Every channel except the ones that only have chats (WhatsApp, fetchChatChannels). */
export async function fetchChannels(sb: SupabaseClient, workspaceId: string): Promise<ConnectedChannel[]> {
  const { data, error } = await sb
    .from('connected_channels')
    .select(CHANNEL_COLUMNS)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error(error.message);
  return postable(data);
}

/**
 * How many networks need a reconnect: every account there lost its
 * connection. A dead row next to a working account is history, and an account
 * switched off or disconnected on purpose is not a problem either.
 */
export function countReconnect(channels: Pick<ConnectedChannel, 'provider' | 'status'>[]): number {
  const live = new Set(channels.filter((c) => c.status === 'connected').map((c) => c.provider));
  return new Set(
    channels.filter((c) => (c.status === 'expired' || c.status === 'error') && !live.has(c.provider)).map((c) => c.provider),
  ).size;
}

/**
 * Live channels only, mobile pull parity
 * (pullCloudChannels: same columns, status='connected'). For the Connect
 * pill, the composers and anything else that can only act on a live
 * channel; the management surfaces keep fetchChannels (all rows).
 */
export async function fetchLiveChannels(sb: SupabaseClient, workspaceId: string): Promise<ConnectedChannel[]> {
  const { data, error } = await sb
    .from('connected_channels')
    .select(CHANNEL_COLUMNS)
    .eq('workspace_id', workspaceId)
    .eq('status', 'connected');
  if (error) throw new Error(error.message);
  return postable(data);
}

/**
 * The channels for the Messages inbox: the live ones, and WhatsApp numbers
 * (p364). A number that lost its connection stays, so its chats can be read.
 */
export async function fetchChatChannels(sb: SupabaseClient, workspaceId: string): Promise<ConnectedChannel[]> {
  const { data, error } = await sb
    .from('connected_channels')
    .select(CHANNEL_COLUMNS)
    .eq('workspace_id', workspaceId)
    .neq('status', 'revoked');
  if (error) throw new Error(error.message);
  return orderChannels((data ?? []) as unknown as ConnectedChannel[]).filter((c) => c.status === 'connected' || c.provider === 'whatsapp');
}

/**
 * The live channels this person may post to (p342): a teammate limited to some
 * channels in Team only sees those in the pickers. The database refuses the
 * others anyway, so a failed lookup shows them all.
 */
export async function fetchPostingChannels(
  sb: SupabaseClient,
  workspaceId: string,
  role: WorkspaceInfo['role'],
): Promise<ConnectedChannel[]> {
  const [channels, usable] = await Promise.all([fetchLiveChannels(sb, workspaceId), usableChannelIds(sb, role)]);
  return usable ? channels.filter((c) => usable.has(c.id)) : channels;
}

/** The channels a teammate has in Team. null: no limit, or the lookup failed. */
export async function usableChannelIds(sb: SupabaseClient, role: WorkspaceInfo['role']): Promise<Set<string> | null> {
  if (role !== 'member') return null;
  const { data, error } = await sb.rpc('my_channel_ids');
  return error ? null : new Set((data ?? []) as string[]);
}

/**
 * Posts and channels for Analytics (p345): a limited teammate gets their own
 * channels only. The database keeps the other channels' numbers back anyway;
 * this also leaves out those channels and what was posted to them.
 */
export async function fetchAnalyticsScope(
  sb: SupabaseClient,
  workspaceId: string,
  role: WorkspaceInfo['role'],
): Promise<{ posts: PostWithTargets[]; channels: ConnectedChannel[] }> {
  const [posts, channels, usable] = await Promise.all([
    fetchPostsLite(sb, workspaceId),
    fetchChannels(sb, workspaceId),
    usableChannelIds(sb, role),
  ]);
  return usable ? { posts: postsOn(posts, usable), channels: channels.filter((c) => usable.has(c.id)) } : { posts, channels };
}

/** Posts with only the targets on these channels; posts left with none go. */
export function postsOn<P extends { post_targets?: { channel_id: string }[] | null }>(posts: P[], usable: Set<string>): P[] {
  return posts
    .map((p) => ({ ...p, post_targets: (p.post_targets ?? []).filter((t) => usable.has(t.channel_id)) }))
    .filter((p) => p.post_targets.length > 0);
}

/** Channels that refuse text-only posts (mobile mediaBlock parity). VK is the
 *  other way round: it refuses any photo or video. */
const MEDIA_PROVIDERS = ['tiktok', 'tiktok_business', 'instagram', 'pinterest', 'youtube'];

/**
 * Text-only posts can't go to media channels, YouTube additionally needs
 * video. Returns the message to show, or null when the media passes.
 */
export function mediaBlock(
  providers: string[],
  media: { kind: string }[],
): { message: string } | null {
  if (media.length && providers.includes('vk')) return { message: VK_NO_MEDIA };
  const flagged = [...new Set(providers.filter((p) => MEDIA_PROVIDERS.includes(p)))];
  const missing = flagged.filter((p) =>
    p === 'youtube' ? !media.some((m) => m.kind === 'video') : media.length === 0,
  );
  if (missing.length === 0) return null;
  const onlyYt = missing.length === 1 && missing[0] === 'youtube';
  return {
    message: onlyYt
      ? 'YouTube needs a video, photos or text alone can’t go there.'
      : 'Attach a photo or video, text-only posts can’t go to those channels.',
  };
}

/* ------------------------------ mutations ------------------------------ */

export type ComposeMode = 'draft' | 'schedule' | 'now';

/**
 * Providers that publish a chain as ONE connected thread (replies), not as
 * separate scheduled posts, mirrors mobile THREAD_CAPS. Everything else
 * publishes each part on its own schedule.
 */
export const CHAIN_PROVIDERS = ['x', 'threads', 'mastodon', 'bluesky'];

/** Non-empty segment bodies, the worker replays these as one connected thread. */
export function threadSegments(bodies: string[]): string[] {
  return bodies.map((s) => (s ?? '').trim()).filter(Boolean);
}

/**
 * One attachment on the way into createPost. Either bytes to upload or an
 * existing media asset (draft edits reuse the row instead of re-uploading).
 */
export type MediaInput =
  | { file: File; kind: 'image' | 'video' }
  | { mediaId: string; kind: 'image' | 'video' | 'document' };

export interface ComposeArgs {
  workspaceId: string;
  userId: string;
  role: WorkspaceInfo['role'];
  title: string;
  body: string;
  mode: ComposeMode;
  scheduleIso: string | null;
  /**
   * Per-provider target options merged into each target. Chain creation sets
   * `{ thread: [...] }` for chain-capable providers on the head part so the
   * worker publishes one connected thread instead of separate posts.
   */
  targetOptions?: Record<string, Record<string, unknown>>;
  /**
   * Per-provider format (mobile parity): 'reel'/'story' on facebook/instagram,
   * 'ghost' on threads, etc. Written to post_targets.format; the worker picks
   * the right publisher from it.
   */
  formats?: Record<string, string>;
  /**
   * Per-channel overrides keyed by connected channel id (PAYG API target
   * parity): custom caption, format, options and the ordered subset of the
   * post's media that this target should publish.
   */
  perChannel?: Record<string, {
    caption?: string;
    format?: string;
    options?: Record<string, unknown>;
    mediaPositions?: number[];
    paygHoldId?: string;
    paygHoldMicros?: number;
  }>;
  /**
   * Queue lead-time check for schedule mode (mobile parity: >= 5 min).
   * createChain sets this false for 'now' chains, whose parts queue from
   * this instant by design. Defaults to true.
   */
  leadCheck?: boolean;
  channels: ConnectedChannel[];
  /** Ordered attachments; existing assets keep their media row (draft edits). */
  media?: MediaInput[];
  files?: { file: File; kind: 'image' | 'video' }[];
  /** P17 chains: segments of one thread share a chainId, ordered by chainPosition. */
  chainId?: string;
  chainPosition?: number;
  /** IANA zone the schedule was chosen in; defaults to the server's device zone. */
  timezone?: string;
  /**
   * Idempotency: reuse an existing client_id instead of minting one (the
   * public API passes its namespaced key so retries return the same post).
   * Defaults to a fresh id.
   */
  clientId?: string;
  /** PAYG API posts: content/media are scrubbed once every target finishes. */
  apiPayg?: boolean;
}

export function extFor(name: string, kind: string): string {
  const m = name.toLowerCase().split('?')[0].match(/\.([a-z0-9]{2,4})$/);
  if (m) return m[1];
  return kind === 'video' ? 'mp4' : 'jpg';
}

export function mimeFor(ext: string, kind: string): string {
  if (kind === 'video') return ext === 'mov' ? 'video/quicktime' : 'video/mp4';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/jpeg';
}

export function newClientId(): string {
  return `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function deviceTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Plan-limit triggers raise messages like `POST_LIMIT: <friendly text>`.
 * Strip the machine tag so the user sees the upgrade-friendly sentence.
 */
export function friendlyLimit(message: string): string {
  const m = message.match(/(?:POST_LIMIT|CHANNEL_LIMIT|SEAT_LIMIT|WORKSPACE_LIMIT):\s*([\s\S]+)/);
  return m ? m[1].trim() : message;
}

/**
 * Create a post and its per-channel targets. Mirrors the mobile write path
 * (cloudPosts.pushPostToCloud) including its ordering rule: media + links
 * BEFORE targets, so the worker can never see a queued target whose media is
 * still missing. Returns the new post id.
 */
/**
 * TikTok's Content Sharing Guidelines: the creator picks the audience, it is
 * never defaulted by Sosial. It comes from the post's own TikTok settings
 * (the Create composer) or, for posts made elsewhere (API, MCP, imports), from
 * the audience the user saved for that account on the Channels page
 * (metadata.ttDefaults), which the worker applies at publish time
 * (worker/src/tiktok.ts optionsOf). Without either, a TikTok post can be
 * drafted but not queued.
 */
export function assertTikTokAudience(
  mode: ComposeMode,
  channels: { id?: string; provider: string; metadata?: unknown }[],
  targetOptions?: Record<string, Record<string, unknown>>,
  perChannel?: Record<string, { options?: Record<string, unknown> }>,
): void {
  const tiktok = channels.filter((c) => c.provider === 'tiktok');
  if (mode === 'draft' || !tiktok.length) return;
  const ready = tiktok.every((c) => {
    const ownPrivacy = (c.id ? perChannel?.[c.id]?.options?.ttPrivacy : undefined) ?? targetOptions?.tiktok?.ttPrivacy;
    if (typeof ownPrivacy === 'string' && ownPrivacy.trim() !== '') return true;
    const d = (c.metadata as { ttDefaults?: { privacy?: unknown } } | null | undefined)?.ttDefaults;
    return typeof d?.privacy === 'string' && d.privacy.trim() !== '';
  });
  if (!ready) {
    throw new Error(
      'TikTok posts need an audience picked in the TikTok settings, save it as a draft and finish it in Create.',
    );
  }
}

/**
 * TikTok photo posts go out with the account's regular TikTok login (TikTok's
 * Business API refuses photos), so refuse them up front for a TikTok channel
 * that has none, instead of queueing a post that will fail. Drafts pass.
 */
async function assertTikTokPhotoReady(
  sb: SupabaseClient,
  workspaceId: string,
  mode: ComposeMode,
  channels: ConnectedChannel[],
  media: MediaInput[],
  perChannel?: ComposeArgs['perChannel'],
  targetOptions?: ComposeArgs['targetOptions'],
): Promise<void> {
  if (mode === 'draft') return;
  // With a shop link the photos go out through the TikTok Shop login instead.
  const shopFor = (c: ConnectedChannel): boolean =>
    !!(perChannel?.[c.id]?.options?.ttShop ?? targetOptions?.[c.provider]?.ttShop);
  const isPhotoFor = (c: ConnectedChannel): boolean => {
    const pos = perChannel?.[c.id]?.mediaPositions;
    const items = Array.isArray(pos) ? pos.map((i) => media[i]).filter(Boolean) : media;
    return items.length > 0 && items.every((m) => m.kind === 'image');
  };
  const photoTt = channels.filter((c) => c.provider === 'tiktok_business' && isPhotoFor(c) && !shopFor(c) && c.metadata?.ttPhotoLogin !== true);
  if (!photoTt.length) return;
  const { data } = await sb
    .from('connected_channels')
    .select(CHANNEL_COLUMNS)
    .eq('workspace_id', workspaceId)
    .eq('provider', 'tiktok')
    .eq('status', 'connected');
  const originals = (data ?? []) as unknown as ConnectedChannel[];
  const why = photoLoginRefusal(missingPhotoLogin(photoTt, [...channels, ...originals], true));
  if (why) throw new Error(why);
}

export async function createPost(sb: SupabaseClient, args: ComposeArgs): Promise<string> {
  const { workspaceId, userId, title, body, mode, channels } = args;
  const media = args.media ?? args.files ?? [];
  const clientId = args.clientId ?? newClientId();
  const needsApproval = args.role === 'member' && mode !== 'draft';
  const scheduledIso =
    mode === 'now' ? new Date().toISOString() : mode === 'schedule' ? args.scheduleIso : null;
  const postStatus = mode === 'draft' ? 'draft' : needsApproval ? 'approval' : 'queued';
  const targetStatus = mode === 'draft' ? 'pending' : needsApproval ? 'needs_approval' : 'queued';
  if (mode === 'schedule' && args.leadCheck !== false) assertQueueLeadTime(scheduledIso);
  assertTikTokAudience(mode, channels, args.targetOptions, args.perChannel);
  await assertTikTokPhotoReady(sb, workspaceId, mode, channels, media, args.perChannel, args.targetOptions);
  if (channels.some((c) => !isPublishableProvider(c.provider))) {
    throw new Error('One of the picked channels cannot be published to.');
  }

  // Validate reused ids before creating the replacement post, so a bad id
  // cannot leave an empty draft behind.
  const reused = media.filter(
    (m): m is Extract<MediaInput, { mediaId: string }> => 'mediaId' in m,
  );
  if (reused.length) {
    // The ids come from the client, so verify they belong to this workspace
    // before linking them (RLS also scopes the select). Never trust an id
    // lifted from another workspace into post_media.
    const ids = [...new Set(reused.map((m) => m.mediaId))];
    const { data: rows, error: mErr } = await sb
      .from('media_assets')
      .select('id, kind')
      .eq('workspace_id', workspaceId)
      .in('id', ids);
    if (mErr) throw new Error(`Could not verify media: ${mErr.message}`);
    const kinds = new Map((rows ?? []).map((r) => [String(r.id), String(r.kind)]));
    for (const m of reused) {
      const kind = kinds.get(m.mediaId);
      if (!kind) throw new Error('An attachment is no longer available. Re-attach it and try again.');
      if (kind !== m.kind) throw new Error('An attachment changed type. Re-attach it and try again.');
    }
  }

  // Media first, uploaded straight to R2 via the `media` edge function, which
  // creates the media_assets row (service role) and marks it ready on complete.
  // Ordering matches mobile (media before targets) so the worker never sees a
  // queued target whose media is still missing. It also runs before the post
  // row: a failed upload must not leave an empty post behind, which an API
  // retry with the same idempotency_key would then return as a success.
  //
  // Draft edits pass the original media ids back in `media`: linking them
  // again keeps the bytes and previews intact without a download/re-upload
  // round-trip (and survives short-lived signed URLs expiring mid-edit).
  const linked: string[] = [];
  for (const item of media) {
    if ('mediaId' in item) {
      linked.push(item.mediaId);
      continue;
    }
    // userId is only consumed by the edge when the caller is service_role.
    const res = await uploadMedia(sb, workspaceId, item.file, item.kind, undefined, userId);
    linked.push(res.mediaId);
  }

  // A caller's own key may name a post that already exists; that one is never
  // removed below.
  const isNew = args.clientId
    ? !(await sb.from('posts').select('id').eq('client_id', clientId).maybeSingle()).data
    : true;

  const { data: prow, error: pErr } = await sb
    .from('posts')
    .upsert(
      {
        workspace_id: workspaceId,
        created_by: userId,
        client_id: clientId,
        title: title.trim(),
        body: body.trim(),
        status: postStatus,
        scheduled_at: scheduledIso,
        timezone: args.timezone ?? deviceTimezone(),
        chain_id: args.chainId ?? null,
        chain_position: args.chainPosition ?? 0,
        ...(args.apiPayg ? { api_payg: true } : {}),
      },
      { onConflict: 'client_id' },
    )
    .select('id')
    .single();
  if (pErr || !prow) throw new Error(friendlyLimit(`Could not save the post: ${pErr?.message ?? 'no row'}`));
  const postId = String((prow as { id: string }).id);

  // Always reset links, even when the edit removed every attachment; otherwise
  // an upsert would keep the old post_media rows and "remove media" would not
  // stick. A brand-new post simply has nothing to delete.
  const { error: delErr } = await sb.from('post_media').delete().eq('post_id', postId);
  if (delErr) throw new Error(friendlyLimit(`Could not reset media links: ${delErr.message}`));
  for (let i = 0; i < linked.length; i++) {
    const { error: linkErr } = await sb
      .from('post_media')
      .insert({ post_id: postId, media_id: linked[i], position: i });
    if (linkErr) throw new Error(`Could not link media: ${linkErr.message}`);
  }

  // Targets last (atomicity, see cloudPosts.ts). Dedupe by channel id: a
  // duplicate entry would insert the same idempotency_key twice and trip
  // post_targets' unique constraint on it.
  const seen = new Set<string>();
  let targeted = 0;
  for (const ch of channels) {
    if (seen.has(ch.id)) continue;
    seen.add(ch.id);
    const override = args.perChannel?.[ch.id];
    const formats = formatList(override?.format ?? args.formats?.[ch.provider], ch.provider);
    const options: Record<string, unknown> = {
      ...(args.targetOptions?.[ch.provider] ?? {}),
      ...(override?.options ?? {}),
    };
    // Facebook / Instagram: post and story can go out together; format keeps
    // the first (feed) value, options.formats carries the full list.
    if (isMultiFormat(ch.provider) && formats.length > 1) options.formats = formats;
    if (override?.mediaPositions) options.mediaPositions = override.mediaPositions;
    const { error: tErr } = await sb.from('post_targets').upsert(
      {
        post_id: postId,
        channel_id: ch.id,
        provider: ch.provider,
        caption: (override?.caption ?? body).trim(),
        format: formats[0] ?? null,
        options,
        status: targetStatus,
        scheduled_at: scheduledIso,
        idempotency_key: `cloud:${clientId}:${ch.id}`,
        ...(override?.paygHoldId ? { payg_hold_id: override.paygHoldId } : {}),
        ...(override?.paygHoldMicros ? { payg_hold_micros: override.paygHoldMicros } : {}),
      },
      { onConflict: 'post_id,channel_id' },
    );
    if (tErr) {
      // Refused before any channel was saved (plan limit...): a post with no
      // channel can never publish and would only turn up later as "failed".
      if (isNew && targeted === 0) await sb.from('posts').delete().eq('id', postId);
      throw new Error(friendlyLimit(`Could not target ${ch.provider}: ${tErr.message}`));
    }
    targeted += 1;
  }

  if (needsApproval) {
    const { error: aErr } = await sb.from('approvals').insert({
      post_id: postId,
      workspace_id: workspaceId,
      requested_by: userId,
      status: 'pending',
    });
    if (aErr) throw new Error(`Could not request approval: ${aErr.message}`);
  }

  return postId;
}

export interface ChainSegmentInput {
  body: string;
  /** Ordered attachments; existing assets keep their media row (draft edits). */
  media?: MediaInput[];
  files?: { file: File; kind: 'image' | 'video' }[];
}

export interface ChainArgs {
  workspaceId: string;
  userId: string;
  role: WorkspaceInfo['role'];
  segments: ChainSegmentInput[];
  mode: ComposeMode;
  /** Start instant for part 1 (schedule mode). Ignored for drafts. */
  startIso: string | null;
  /** Minutes between parts. */
  gapMinutes: number;
  channels: ConnectedChannel[];
  /** IANA zone the start was chosen in; defaults to the server's device zone. */
  timezone?: string;
  /** Per-provider format for the head targets (see ComposeArgs.formats). */
  formats?: Record<string, string>;
  /** Per-provider target options for the head targets (e.g. threads
   *  community topic), merged under the chain `{ thread }` options. */
  targetOptions?: Record<string, Record<string, unknown>>;
}

/**
 * Create a threaded chain: one post row per segment sharing a chainId,
 * schedules staggered by gapMinutes so the minutely cron + worker publish
 * the parts in order with no worker changes. 'now' maps to a schedule
 * staggered from this instant. Returns the new post ids in order.
 *
 * Chain-capable providers (x/threads/mastodon/bluesky) publish the whole
 * chain as ONE connected thread: only the head part gets their targets, with
 * `options.thread` carrying every segment, exactly what the mobile app
 * writes. Later parts keep targets for the remaining providers only, and a
 * part with no providers left is skipped (no ghost rows).
 */
export async function createChain(sb: SupabaseClient, args: ChainArgs): Promise<string[]> {
  const gapMs = Math.max(0, Math.min(1440, args.gapMinutes || 0)) * 60_000;
  const base =
    args.mode === 'now'
      ? Date.now()
      : args.startIso
        ? new Date(args.startIso).getTime()
        : null;
  if (args.mode !== 'draft' && (base === null || Number.isNaN(base))) {
    throw new Error('Choose a valid start date and time.');
  }
  if (args.mode === 'schedule') assertQueueLeadTime(args.startIso);
  const thread = threadSegments(args.segments.map((s) => s.body));
  const soloChs = args.channels.filter((c) => !CHAIN_PROVIDERS.includes(c.provider));
  const chainId = crypto.randomUUID();
  const ids: string[] = [];
  for (let i = 0; i < args.segments.length; i++) {
    const seg = args.segments[i];
    // Head carries every channel; later parts keep non-chain providers only.
    const partChannels = i === 0 ? args.channels : soloChs;
    if (partChannels.length === 0) continue;
    const chainOpts =
      i === 0 && thread.length > 1
        ? Object.fromEntries(
            args.channels
              .filter((c) => CHAIN_PROVIDERS.includes(c.provider))
              .map((c) => [c.provider, { thread, ...(args.targetOptions?.[c.provider] ?? {}) }]),
          )
        : undefined;
    const targetOptions =
      chainOpts ?? (i === 0 ? args.targetOptions : undefined);
    const iso =
      args.mode === 'draft' || base === null ? null : new Date(base + i * gapMs).toISOString();
    const id = await createPost(sb, {
      workspaceId: args.workspaceId,
      userId: args.userId,
      role: args.role,
      title: '',
      body: seg.body,
      mode: args.mode === 'now' ? 'schedule' : args.mode,
      scheduleIso: iso,
      // 'now' chains queue from this instant by design, no lead check.
      leadCheck: args.mode !== 'now',
      targetOptions,
      formats: args.formats,
      channels: partChannels,
      media: seg.media ?? seg.files,
      chainId,
      chainPosition: i,
      timezone: args.timezone,
    });
    ids.push(id);
  }
  return ids;
}

/** Move a post (and its still-queued targets) to a new instant. */
export async function reschedulePost(sb: SupabaseClient, postId: string, iso: string): Promise<void> {
  assertQueueLeadTime(iso);
  const { error } = await sb.from('posts').update({ scheduled_at: iso }).eq('id', postId);
  if (error) throw new Error(friendlyLimit(error.message));
  const { error: tErr } = await sb
    .from('post_targets')
    .update({ scheduled_at: iso })
    .eq('post_id', postId)
    .in('status', ['queued', 'pending']);
  if (tErr) throw new Error(friendlyLimit(tErr.message));
  // A one-tap channel that already reminded: remind again at the new time.
  const { error: rErr } = await sb
    .from('post_targets')
    .update({ status: 'queued', scheduled_at: iso })
    .eq('post_id', postId)
    .eq('status', 'ready');
  if (rErr) throw new Error(friendlyLimit(rErr.message));
}

/**
 * Per-channel time management (mobile parity): one post can publish each of
 * its channels at a different instant. The post keeps the earliest time; each
 * still-queued target gets its own. Already-sent/failed targets are untouched.
 */
export async function rescheduleChannels(
  sb: SupabaseClient,
  postId: string,
  times: { channelId: string; iso: string }[],
): Promise<void> {
  if (times.length === 0) return;
  for (const t of times) assertQueueLeadTime(t.iso);
  const earliest = times.map((t) => t.iso).sort()[0];
  const { error } = await sb.from('posts').update({ scheduled_at: earliest }).eq('id', postId);
  if (error) throw new Error(friendlyLimit(error.message));
  for (const t of times) {
    const { error: tErr } = await sb
      .from('post_targets')
      .update({ scheduled_at: t.iso })
      .eq('post_id', postId)
      .eq('channel_id', t.channelId)
      .in('status', ['queued', 'pending']);
    if (tErr) throw new Error(friendlyLimit(tErr.message));
  }
}

/** Target states a channel move may touch: nothing that has gone out or is going out. */
const MOVABLE_TARGET = ['queued', 'pending', 'needs_approval'];

/**
 * Move a post from one channel to another (the calendar's Channels board):
 * every part of a thread moves. The new target keeps the old one's status,
 * time and caption and starts from the destination network's defaults
 * (format and options empty). It is written before the old one is removed,
 * so a failure never leaves a post with no channel. The caller checks the
 * destination's rules (checkCompatibility, TikTok audience) first.
 */
export async function moveTargetChannel(
  sb: SupabaseClient,
  postIds: string[],
  fromChannelId: string,
  to: { id: string; provider: string },
): Promise<void> {
  if (fromChannelId === to.id) return;
  for (const postId of postIds) {
    const { data: old, error } = await sb
      .from('post_targets')
      .select('caption, status, scheduled_at')
      .eq('post_id', postId)
      .eq('channel_id', fromChannelId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!old) continue;
    if (!MOVABLE_TARGET.includes(old.status)) {
      throw new Error('This post is already going out on that channel, so it can no longer move.');
    }
    const { error: iErr } = await sb.from('post_targets').insert({
      post_id: postId,
      channel_id: to.id,
      provider: to.provider,
      caption: old.caption,
      format: null,
      options: {},
      status: old.status,
      scheduled_at: old.scheduled_at,
      idempotency_key: `cloud:move:${postId}:${to.id}:${Date.now()}`,
    });
    if (iErr) throw new Error(friendlyLimit(`Could not move to ${to.provider}: ${iErr.message}`));
    const { error: dErr } = await sb.from('post_targets').delete().eq('post_id', postId).eq('channel_id', fromChannelId);
    if (dErr) throw new Error(dErr.message);
  }
}

/**
 * Same rule as assertTikTokAudience, for a post that already exists: a draft's
 * TikTok targets can only be queued once they carry the audience the user
 * picked in Create (drafts made by the API or imports have none).
 */
export async function assertTikTokTargetsReady(sb: SupabaseClient, postId: string): Promise<void> {
  const { data, error } = await sb
    .from('post_targets')
    .select('options')
    .eq('post_id', postId)
    .eq('provider', 'tiktok')
    .in('status', ['pending', 'queued', 'failed']);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { options: Record<string, unknown> | null }[];
  const missing = rows.some((r) => {
    const privacy = r.options?.ttPrivacy;
    return typeof privacy !== 'string' || !privacy.trim();
  });
  if (missing) {
    throw new Error('TikTok posts need an audience picked in the TikTok settings, open this post in Create and pick one.');
  }
}

/**
 * The post row is lifted before its channels (the publish trigger needs that
 * order), so when the plan limit refuses the channels the post must go back
 * to where it was: a "queued" post with nothing queued never publishes.
 * Returns the function that puts it back.
 */
async function rememberPost(sb: SupabaseClient, postId: string): Promise<() => Promise<void>> {
  const { data } = await sb.from('posts').select('status, scheduled_at').eq('id', postId).maybeSingle();
  return async () => {
    if (data) await sb.from('posts').update(data).eq('id', postId);
  };
}

/** Publish a draft right away: queue the post and its targets for this minute. */
export async function publishPostNow(sb: SupabaseClient, postId: string): Promise<void> {
  await assertTikTokTargetsReady(sb, postId);
  const putBack = await rememberPost(sb, postId);
  const now = new Date().toISOString();
  const { error } = await sb
    .from('posts')
    .update({ status: 'queued', scheduled_at: now })
    .eq('id', postId);
  if (error) throw new Error(error.message);
  const { error: tErr } = await sb
    .from('post_targets')
    .update({ status: 'queued', scheduled_at: now })
    .eq('post_id', postId)
    .in('status', ['pending', 'queued', 'failed']);
  if (tErr) {
    await putBack();
    throw new Error(friendlyLimit(tErr.message));
  }
}

/** Delete from Sosial. What is already live on the networks stays there (p333). */
export async function deletePost(sb: SupabaseClient, postId: string): Promise<void> {
  // .select() is a tripwire: without it, an RLS-blocked delete returns zero
  // rows and NO error, silently leaving the post in the list after refresh.
  // With it we can fail loudly instead of pretending the delete landed.
  const { error, data } = await sb.from('posts').delete().eq('id', postId).select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error('Delete was blocked (permissions). Reload the page and try again.');
  }
}

/**
 * Delete from Sosial only (p260): the post leaves Sosial but stays live on
 * the networks.
 */
export async function deletePostKeepRemote(sb: SupabaseClient, postId: string): Promise<void> {
  const { error } = await sb.rpc('delete_post_keep_remote', { p_post: postId });
  if (error) throw new Error(error.message);
}

/** Delete from Sosial and from the networks (p333). Only when the user chose that. */
export async function deletePostEverywhere(sb: SupabaseClient, postId: string): Promise<void> {
  const { error } = await sb.rpc('delete_post_everywhere', { p_post: postId });
  if (error) throw new Error(error.message);
}

/* -------------------------------- retry -------------------------------- */

/**
 * Re-queue only the channels that failed on this post. Sent targets are left
 * alone (never publish twice), skipped or pending ones are untouched, and the
 * `sync_publish_job` trigger turns each target set back to 'queued' into a
 * fresh publish job. Returns how many channels were re-queued.
 */
export async function retryFailedTargets(sb: SupabaseClient, postId: string): Promise<number> {
  const { data: targets, error } = await sb
    .from('post_targets')
    .select('id')
    .eq('post_id', postId)
    .eq('status', 'failed');
  if (error) throw new Error(error.message);
  const ids = ((targets ?? []) as { id: string }[]).map((t) => t.id);
  if (!ids.length) return 0;

  // The publish trigger only enqueues a target while its post is in a
  // publishable state, so lift the post out of 'failed' first: 'partial' when
  // something already went out, 'queued' when nothing did. Without this the
  // trigger deletes the job it was about to create.
  const { count } = await sb
    .from('post_targets')
    .select('id', { count: 'exact', head: true })
    .eq('post_id', postId)
    .eq('status', 'sent');
  const next = (count ?? 0) > 0 ? 'partial' : 'queued';
  const putBack = await rememberPost(sb, postId);
  const { error: postErr, data: postRows } = await sb.from('posts').update({ status: next }).eq('id', postId).select('id');
  if (postErr) throw new Error(postErr.message);
  if (!postRows || postRows.length === 0) throw new Error('Retry was blocked (permissions). Reload the page and try again.');

  const now = new Date().toISOString();
  const { error: targetErr, data: updated } = await sb
    .from('post_targets')
    .update({ status: 'queued', last_error: null, attempts: 0, scheduled_at: now })
    .in('id', ids)
    .select('id');
  if (targetErr) {
    await putBack();
    throw new Error(friendlyLimit(targetErr.message));
  }
  if (!updated || updated.length === 0) throw new Error('Retry was blocked (permissions). Reload the page and try again.');
  return updated.length;
}

/* ------------------------------ approvals ------------------------------ */

export async function openApproval(
  sb: SupabaseClient,
  postId: string,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const { data: existing } = await sb
    .from('approvals')
    .select('id')
    .eq('post_id', postId)
    .eq('status', 'pending')
    .maybeSingle();
  if (existing) return;
  const { error } = await sb.from('approvals').insert({
    post_id: postId,
    workspace_id: workspaceId,
    requested_by: userId,
    status: 'pending',
  });
  if (error) throw new Error(error.message);
}

/** Member: send a draft/post to an owner or admin for review. */
export async function submitForApproval(
  sb: SupabaseClient,
  args: { postId: string; workspaceId: string; userId: string },
): Promise<void> {
  const putBack = await rememberPost(sb, args.postId);
  const { error } = await sb.from('posts').update({ status: 'approval' }).eq('id', args.postId);
  if (error) throw new Error(error.message);
  const { error: tErr } = await sb
    .from('post_targets')
    .update({ status: 'needs_approval' })
    .eq('post_id', args.postId)
    .in('status', ['pending', 'queued']);
  if (tErr) {
    await putBack();
    throw new Error(friendlyLimit(tErr.message));
  }
  await openApproval(sb, args.postId, args.workspaceId, args.userId);
}

/** Owner/admin: approve, the post queues (or stays queued at its slot). */
export async function approvePost(
  sb: SupabaseClient,
  args: { postId: string; userId: string; comment?: string },
): Promise<void> {
  const now = new Date().toISOString();
  const { data: prow, error: rErr } = await sb
    .from('posts')
    .select('scheduled_at')
    .eq('id', args.postId)
    .single();
  if (rErr) throw new Error(rErr.message);
  const iso = (prow as { scheduled_at: string | null } | null)?.scheduled_at ?? now;
  const putBack = await rememberPost(sb, args.postId);

  const { error } = await sb
    .from('posts')
    .update({ status: 'queued', scheduled_at: iso })
    .eq('id', args.postId);
  if (error) throw new Error(error.message);
  const { error: tErr } = await sb
    .from('post_targets')
    .update({ status: 'queued', scheduled_at: iso })
    .eq('post_id', args.postId)
    .in('status', ['needs_approval', 'pending']);
  if (tErr) {
    await putBack();
    throw new Error(friendlyLimit(tErr.message));
  }
  await sb
    .from('approvals')
    .update({ status: 'approved', decided_by: args.userId, decided_at: now, comment: args.comment ?? null })
    .eq('post_id', args.postId)
    .eq('status', 'pending');
}

/** Owner/admin: send back with a comment, the post returns to drafts. */
export async function requestChanges(
  sb: SupabaseClient,
  args: { postId: string; userId: string; comment?: string },
): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await sb.from('posts').update({ status: 'draft' }).eq('id', args.postId);
  if (error) throw new Error(error.message);
  await sb
    .from('post_targets')
    .update({ status: 'pending' })
    .eq('post_id', args.postId)
    .in('status', ['needs_approval', 'queued']);
  await sb
    .from('approvals')
    .update({
      status: 'changes_requested',
      decided_by: args.userId,
      decided_at: now,
      comment: args.comment ?? null,
    })
    .eq('post_id', args.postId)
    .eq('status', 'pending');
}
