import { NextResponse } from 'next/server';
import { createClientFor } from '@/lib/supabase/request';
import { ShopError, sellerGetFor, shopOpenTo, shopTeam, visibleSellerRows } from '@/lib/tiktokShopServer';
import {
  DAY_RE, LOOKBACK_DAYS, addStats, latestDay, mergeVideos, readOverview, readVideoBatch, readVideoList, shopDates, shopToday, splitDates,
  type SellerShop, type SellerStats, type ShopVideoStat, type ShopVideoTotals,
} from '@/lib/tiktokShopSeller';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PATH = '/analytics';
const daysAgo = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const newest = (answers: unknown[]) => answers.map(latestDay).filter((d): d is string => !!d).sort().pop() ?? null;

/**
 * GET ?workspace_id=…&shop=…&from=YYYY-MM-DD&to=YYYY-MM-DD : one shop's videos in those days.
 * GET ?workspace_id=…&videos=1,2 : those videos in the shop that sells through them, last 180 days.
 * Read from TikTok each time and never stored.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const sb = await createClientFor(req);
  const team = (await shopOpenTo(sb)) ? await shopTeam(sb, q.get('workspace_id')) : null;
  if (!team) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  try {
    const shops = (await visibleSellerRows(sb, team)).flatMap((s) => s.shops.map((shop) => ({ sellerId: s.id, shop })));
    if (q.has('videos')) {
      const videos = [...new Set((q.get('videos') ?? '').split(',').filter((v) => /^\d{1,32}$/.test(v)))].slice(0, 50);
      return NextResponse.json(await ofVideos(shops, videos));
    }
    const one = shops.find((s) => s.shop.id === q.get('shop'));
    const from = q.get('from') ?? '';
    const to = q.get('to') ?? '';
    if (!one || !DAY_RE.test(from) || !DAY_RE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    return NextResponse.json(await ofShop(one.sellerId, one.shop, from, to));
  } catch (e) {
    console.error(`[tiktok-shop] seller stats: ${e instanceof Error ? e.message : 'unknown'}`);
    return NextResponse.json({ error: e instanceof ShopError ? e.code : 'failed' }, { status: 502 });
  }
}

async function ofShop(sellerId: string, shop: SellerShop, from: string, to: string): Promise<SellerStats> {
  const range = shopDates(from, to, shopToday(shop.region));
  if (!range) return { totals: null, videos: [], countedTo: null, cut: false };
  const get = (path: string, d: { start: string; end: string }, more = {}) =>
    sellerGetFor(sellerId, path, { shop_cipher: shop.cipher, start_date_ge: d.start, end_date_lt: d.end, ...more });
  // Totals take 60 days at a time, the list 30.
  const [overviews, lists] = await Promise.all([
    Promise.all(splitDates(range, 60).map((d) => get(`${PATH}/202609/shop_videos/overview_performance`, d))),
    Promise.all(splitDates(range, 30).map((d) => get(`${PATH}/202605/shop_videos/performance`, d, { page_size: '100', sort_field: 'gmv', sort_order: 'DESC' }))),
  ]);
  const totals = overviews.map(readOverview).filter((t): t is ShopVideoTotals => !!t);
  return {
    totals: totals.length ? totals.reduce(addStats) : null,
    videos: mergeVideos(lists.flatMap(readVideoList)).slice(0, 20),
    countedTo: newest([...overviews, ...lists]),
    cut: range.cut,
  };
}

async function ofVideos(shops: { sellerId: string; shop: SellerShop }[], videos: string[]): Promise<SellerStats> {
  const none: SellerStats = { totals: null, videos: [], countedTo: null, cut: false };
  if (!videos.length) return none;
  let problem: unknown = null;
  for (const { sellerId, shop } of shops) {
    const today = shopToday(shop.region);
    const range = { start: daysAgo(today, LOOKBACK_DAYS - 1), end: today };
    try {
      const answers = await Promise.all(
        splitDates(range, 60).map((d) =>
          sellerGetFor(sellerId, `${PATH}/202609/shop_videos/batch_performance`, {
            shop_cipher: shop.cipher, start_date_ge: d.start, end_date_lt: d.end, video_ids: videos.join(','),
          }),
        ),
      );
      const found: ShopVideoStat[] = mergeVideos(answers.flatMap(readVideoBatch));
      if (found.length) {
        const { views, clicks, orders, items, sales, currency } = found.reduce(addStats);
        return { totals: { views, clicks, orders, items, sales, currency }, videos: found, countedTo: newest(answers), cut: false };
      }
    } catch (e) {
      // One shop that cannot answer must not hide another that can.
      problem ??= e;
    }
  }
  if (problem) throw problem;
  return none;
}
