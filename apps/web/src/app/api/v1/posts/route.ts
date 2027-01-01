import { needsApproval } from '@/lib/postApproval';
import { NO_CHANNEL_ACCESS, channelAllowed, channelLimit } from '@/lib/chatAccess';
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { unauthorized, verifyApiKey } from '@/lib/apiAuth';
import { apiClientId, isValidIdempotencyKey } from '@/lib/apiKeys';
import { ALL_PROVIDERS } from '@/lib/providers';
import { createPost, fetchLiveChannels, friendlyLimit, mediaBlock } from '@/lib/posts';
import { apiArticleOptions, nonArticleProviders, parseApiArticle } from '@/lib/apiArticle';
import { MAX_TAGS, parseTags } from '@/lib/mentions';
import { coverOptions, isTikTok, parseTiktokCover, tiktokCoverProblem, type TiktokCover } from '@/lib/tiktokCover';
import { meterPaygCall } from '@/lib/apiPaygMeter';
import { pricePostCreation } from '@/lib/apiPaygPostPricing';
import { ingestRemoteMedia, materializeTempMedia, REMOTE_INGEST_BUDGET_MS } from '@/lib/apiPaygMediaIngest';
import {
  PAYG_IMAGE_MAX_BYTES,
  PAYG_VIDEO_MAX_BYTES,
  formatPaygBytes,
  paygVideoCapBytes,
} from '@/lib/apiPaygMediaLimits';

export const dynamic = 'force-dynamic';

const STATUSES = new Set([
  'draft',
  'approval',
  'queued',
  'publishing',
  'sent',
  'partial',
  'failed',
]);

/** Recent posts, powers Zapier/Make polling triggers ("new sent post"). */
export async function GET(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;
  return meterPaygCall(req, ctx, 'read', async () => {
    const url = new URL(req.url);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20));
    const status = url.searchParams.get('status');
    if (status !== null && !STATUSES.has(status)) {
      return Response.json(
        { error: `Unknown status '${status}'.` },
        { status: 400 },
      );
    }
    const admin = supabaseAdmin();
    let q = admin
      .from('posts')
      .select('id, body, status, scheduled_at, created_at')
      .eq('workspace_id', ctx.workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (status) q = q.eq('status', status);
    const { data, error } = await q;
    if (error) return Response.json({ error: 'Could not list posts.' }, { status: 500 });
    return Response.json({ posts: data ?? [] });
  });
}

const MAX_MEDIA_FILES = 5;

function bad(msg: string): Response {
  return Response.json({ error: msg }, { status: 400 });
}

async function workspaceOwner(
  admin: ReturnType<typeof supabaseAdmin>,
  workspaceId: string,
): Promise<string | null> {
  const { data } = await admin
    .from('workspace_members')
    .select('user_id')
    .eq('workspace_id', workspaceId)
    .eq('role', 'owner')
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();
  return (data as { user_id: string } | null)?.user_id ?? null;
}

/**
 * Create a post, the Zapier/Make "create post" action. One call targets
 * every connected account of each listed provider. Retries with the same
 * idempotency_key return the original post.
 */
export async function POST(req: Request) {
  const ctx = await verifyApiKey(req);
  if (!ctx) return unauthorized();
  if (ctx.rateLimited) return ctx.rateLimited;

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad('Body must be JSON.');
  }

  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!text) return bad('`text` is required and must not be empty.');
  if (text.length > 10000) return bad('`text` must be 10,000 characters or fewer.');

  const mode =
    b.mode === 'now' || b.mode === 'draft' || b.mode === 'schedule'
      ? b.mode
      : typeof b.scheduled_at === 'string'
        ? 'schedule'
        : 'draft';

  let scheduleIso: string | null = null;
  if (mode === 'schedule') {
    if (typeof b.scheduled_at !== 'string' || Number.isNaN(Date.parse(b.scheduled_at))) {
      return bad('`scheduled_at` must be an ISO timestamp when mode is schedule.');
    }
    scheduleIso = new Date(b.scheduled_at).toISOString();
  }

  const providers = Array.isArray(b.channels)
    ? [...new Set(b.channels.filter((p): p is string => typeof p === 'string'))]
    : [];
  if (!providers.length) return bad('`channels` is required, e.g. ["instagram", "tiktok"].');
  const unknown = providers.filter((p) => !(ALL_PROVIDERS as string[]).includes(p));
  if (unknown.length) return bad(`Unknown channels: ${unknown.join(', ')}.`);

  let timezone: string | undefined;
  if (b.timezone !== undefined) {
    if (typeof b.timezone !== 'string') return bad('`timezone` must be an IANA name.');
    try {
      Intl.DateTimeFormat(undefined, { timeZone: b.timezone });
      timezone = b.timezone;
    } catch {
      return bad(`Unknown timezone '${b.timezone}'.`);
    }
  }

  const title = typeof b.title === 'string' ? b.title.slice(0, 200) : '';

  // Optional long-form article for the blogging channels (WordPress, Ghost,
  // Dev.to, Hashnode): rendered by the caller, published as the post's body.
  const parsedArticle = parseApiArticle(b.article);
  if (parsedArticle && 'error' in parsedArticle) return bad(parsedArticle.error);
  const article = parsedArticle?.article ?? null;
  if (article) {
    const wrong = nonArticleProviders(providers);
    if (wrong.length) return bad(`\`article\` only goes to blogging channels (wordpress, ghost, devto, hashnode), not: ${wrong.join(', ')}.`);
    if (!title.trim()) return bad('`title` is required with an `article`.');
  }

  const rawUrls = b.media_urls === undefined ? [] : b.media_urls;
  if (!Array.isArray(rawUrls) || rawUrls.some((u) => typeof u !== 'string')) {
    return bad('`media_urls` must be an array of https URLs.');
  }
  const rawTempIds = b.temp_media_ids === undefined ? [] : b.temp_media_ids;
  if (!Array.isArray(rawTempIds) || rawTempIds.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) {
    return bad('`temp_media_ids` must be an array of temporary media ids.');
  }
  if (rawUrls.length + rawTempIds.length > MAX_MEDIA_FILES) return bad('At most 5 media files per post.');

  // The cover on TikTok: a moment of the video, an own picture or a photo.
  let ttCover: TiktokCover | null = null;
  if (b.tiktok_cover !== undefined) {
    const parsed = parseTiktokCover(b.tiktok_cover);
    if ('error' in parsed) return bad(parsed.error);
    ttCover = parsed.cover;
    if (ttCover && !providers.some(isTikTok)) return bad('`tiktok_cover` needs a TikTok channel on the post.');
  }

  const admin = supabaseAdmin();
  const limit = await channelLimit(admin, ctx.workspaceId, ctx.createdBy);
  const connected = await fetchLiveChannels(admin, ctx.workspaceId);
  // Only on the channels the key's maker has in Team (p342).
  const live = connected.filter((c) => channelAllowed(limit, c.id));
  const chosen = live.filter((c) => providers.includes(c.provider));
  const missing = providers.filter((p) => !chosen.some((c) => c.provider === p));
  if (missing.some((p) => connected.some((c) => c.provider === p))) {
    return Response.json({ error: NO_CHANNEL_ACCESS, code: 'forbidden' }, { status: 403 });
  }
  if (missing.length) {
    return bad(
      `No connected channel for: ${missing.join(', ')}. Connect it in Sosial first.`,
    );
  }

  let clientId: string | undefined;
  if (b.idempotency_key !== undefined) {
    if (!isValidIdempotencyKey(b.idempotency_key)) {
      return bad('`idempotency_key` must be 1-128 characters with no spaces.');
    }
    clientId = apiClientId(ctx.keyId, b.idempotency_key);
    const { data: existing } = await admin
      .from('posts')
      .select('id, status, scheduled_at')
      .eq('client_id', clientId)
      .maybeSingle();
    if (existing) return Response.json({ ...(existing as object), deduped: true });
  }

  // A teammate's key posts like the teammate: it waits for approval (p343).
  let byTeammate: boolean;
  try {
    byTeammate = await needsApproval(admin, ctx.workspaceId, ctx.createdBy);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'Try again.' }, { status: 503 });
  }

  const author = ctx.createdBy ?? (await workspaceOwner(admin, ctx.workspaceId));
  if (!author) {
    return Response.json({ error: 'Workspace has no owner to attribute the post to.' }, { status: 500 });
  }

  const mediaUrls = rawUrls as string[];
  const tempIds = rawTempIds as string[];
  const mediaInputs: { mediaId: string; kind: 'image' | 'video' }[] = [];
  const createdAssets: { mediaId: string; fromTemp: boolean }[] = [];
  const cleanupCreatedAssets = async () => {
    for (const a of createdAssets) {
      if (a.fromTemp) {
        await admin
          .from('media_assets')
          .delete()
          .eq('id', a.mediaId)
          .eq('workspace_id', ctx.workspaceId);
      } else {
        await admin.from('job_queue').upsert(
          {
            kind: 'cleanup_media',
            payload: { media_id: a.mediaId },
            run_at: new Date().toISOString(),
            idempotency_key: `cleanup_media:${a.mediaId}`,
          },
          { onConflict: 'idempotency_key', ignoreDuplicates: true },
        );
      }
    }
  };
  let maxVideo = PAYG_VIDEO_MAX_BYTES;
  for (const c of chosen) maxVideo = Math.min(maxVideo, paygVideoCapBytes(c.provider));
  const ingestDeadline = Date.now() + REMOTE_INGEST_BUDGET_MS;
  try {
    for (let i = 0; i < mediaUrls.length; i += 1) {
      if (!URL.canParse(mediaUrls[i])) throw new Error(`media_urls[${i}] is not a valid URL.`);
      const got = await ingestRemoteMedia(admin, {
        url: mediaUrls[i],
        workspaceId: ctx.workspaceId,
        userId: author,
        maxVideoBytes: maxVideo,
        timeoutMs: ingestDeadline - Date.now(),
        label: `media_urls[${i}]`,
      });
      if (!got.ok) throw new Error(`media_urls[${i}]: ${got.error}`);
      mediaInputs.push({ mediaId: got.mediaId, kind: got.kind });
      createdAssets.push({ mediaId: got.mediaId, fromTemp: false });
    }
    if (tempIds.length) {
      const { data, error } = await admin
        .from('api_temp_media')
        .select('id, kind, mime_type, storage_path, byte_size, expires_at')
        .eq('workspace_id', ctx.workspaceId)
        .in('id', tempIds)
        .gt('expires_at', new Date().toISOString());
      if (error) throw new Error('Could not load temporary media.');
      const rows = (data ?? []) as {
        id: string;
        kind: string;
        mime_type: string;
        storage_path: string;
        byte_size: number;
      }[];
      if (rows.length !== tempIds.length) {
        throw new Error('One or more temp_media_ids are missing, expired or not in this workspace.');
      }
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (let i = 0; i < tempIds.length; i += 1) {
        const row = byId.get(tempIds[i])!;
        if (row.kind === 'document') throw new Error(`temp_media_ids[${i}]: documents are not supported here.`);
        const kind: 'image' | 'video' = row.kind === 'video' ? 'video' : 'image';
        const bytes = Number(row.byte_size ?? 0);
        const cap = kind === 'video' ? maxVideo : PAYG_IMAGE_MAX_BYTES;
        if (bytes > cap) {
          throw new Error(
            `temp_media_ids[${i}]: ${kind === 'video' ? 'video' : 'image'} is larger than ${formatPaygBytes(cap)}.`,
          );
        }
        const mat = await materializeTempMedia(admin, {
          workspaceId: ctx.workspaceId,
          userId: author,
          temp: {
            kind,
            mime_type: row.mime_type,
            storage_path: row.storage_path,
            byte_size: bytes,
          },
        });
        if (!mat.ok) throw new Error(mat.error);
        mediaInputs.push({ mediaId: mat.mediaId, kind });
        createdAssets.push({ mediaId: mat.mediaId, fromTemp: true });
      }
    }
  } catch (e) {
    await cleanupCreatedAssets();
    return bad(e instanceof Error ? e.message : 'Could not fetch media.');
  }
  const blocked = mediaBlock(
    chosen.map((c) => c.provider),
    mediaInputs.map((m) => ({ kind: m.kind })),
  );
  if (blocked) {
    await cleanupCreatedAssets();
    return bad(blocked.message);
  }

  const coverProblem = ttCover && tiktokCoverProblem(ttCover, chosen, mediaInputs);
  if (coverProblem) {
    await cleanupCreatedAssets();
    return bad(coverProblem);
  }

  // Optional cover image for the video networks (YouTube thumbnail today).
  // One image for every channel: the worker ignores it where the platform has
  // no custom thumbnail.
  const coverUrl = typeof b.cover_url === 'string' && /^https:\/\//i.test(b.cover_url) ? b.cover_url : null;

  // Optional tagged people: handles, or {handle, x, y} for Instagram photo
  // tag positions. Each network turns them into its own mention format at
  // publish time (lib/mentions.ts).
  if (b.tags !== undefined && (!Array.isArray(b.tags) || b.tags.length > MAX_TAGS)) {
    return bad(`\`tags\` must be an array of at most ${MAX_TAGS} handles.`);
  }
  const tags = parseTags(b.tags);

  const perProvider: Record<string, Record<string, unknown>> = {};
  for (const c of chosen) {
    if (article) perProvider[c.provider] = apiArticleOptions(article);
    if (coverUrl) perProvider[c.provider] = { ...(perProvider[c.provider] ?? {}), cover_url: coverUrl };
    if (ttCover && isTikTok(c.provider)) perProvider[c.provider] = { ...(perProvider[c.provider] ?? {}), ...coverOptions(ttCover) };
    if (tags.length) perProvider[c.provider] = { ...(perProvider[c.provider] ?? {}), tags };
  }

  const effectiveMode =
    ctx.postingMode === 'draft' || mode === 'draft'
      ? 'draft'
      : ctx.postingMode === 'approve' || byTeammate
        ? 'approve'
        : mode;
  const charge = pricePostCreation({
    providers,
    channels: chosen,
    text,
    mode: effectiveMode,
  });

  return meterPaygCall(req, ctx, charge, async () => {
    const postClientId = clientId ?? `api_${randomUUID()}`;
    let postId: string;
    try {
      postId = await createPost(admin, {
        workspaceId: ctx.workspaceId,
        userId: author,
        // p257: Approve first = the Approvals queue (like a member's post);
        // Drafts only = always a draft.
        role: ctx.postingMode === 'approve' || byTeammate ? 'member' : 'owner',
        title,
        body: text,
        mode: ctx.postingMode === 'draft' ? 'draft' : mode,
        scheduleIso,
        channels: chosen,
        media: mediaInputs,
        timezone,
        clientId: postClientId,
        apiPayg: ctx.billingMode === 'payg',
        ...(Object.keys(perProvider).length ? { targetOptions: perProvider } : {}),
      });
    } catch (e) {
      const { data: orphan } = await admin
        .from('posts')
        .select('id')
        .eq('client_id', postClientId)
        .maybeSingle();
      if (!orphan) await cleanupCreatedAssets();
      const msg = e instanceof Error ? e.message : 'Could not create the post.';
      if (/POST_LIMIT|CHANNEL_LIMIT/.test(msg)) {
        return Response.json({ error: friendlyLimit(msg) }, { status: 402 });
      }
      return bad(friendlyLimit(msg));
    }

    if (tempIds.length) {
      await admin.from('job_queue').upsert(
        tempIds.map((id) => ({
          kind: 'cleanup_media',
          payload: { api_temp_media_id: id },
          run_at: new Date().toISOString(),
          idempotency_key: `cleanup_api_temp_now:${id}:${postId}`,
        })),
        { onConflict: 'idempotency_key', ignoreDuplicates: true },
      );
    }

    const [{ data: post }, { data: targets }] = await Promise.all([
      admin.from('posts').select('id, status, scheduled_at').eq('id', postId).maybeSingle(),
      admin.from('post_targets').select('provider, channel_id, status').eq('post_id', postId),
    ]);
    return Response.json(
      { ...(post as object), targets: targets ?? [], ...(tempIds.length ? { temp_media_cleanup: 'queued' } : {}) },
      { status: 201 },
    );
  });
}
