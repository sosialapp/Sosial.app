import type { Metadata } from 'next';
import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import { notFound } from 'next/navigation';
import LinkPageView from '@/components/LinkPageView';
import LinkViewBeacon from '@/components/LinkViewBeacon';
import LinkOrderThanks from '@/components/LinkOrderThanks';
import { HANDLE_RE } from '@/lib/linkPage';
import { linkPageTag, loadPublicPage } from '@/lib/linkPageServer';
import { SITE_URL } from '@/lib/seo';
import { cleanProfile } from '@/lib/linkProfile';

/** Re-read at most once a minute; signed image URLs last two days. */
export const revalidate = 60;

/**
 * The page's data, kept for a minute across visits (the site's layout reads
 * the language cookie, so the page itself renders per request; this keeps
 * that render from going to the database). Publishing clears it at once
 * (api/link/release). Keeping it also keeps the signed image addresses the
 * same between visits, so browsers reuse the images they already have.
 * cache() shares one load between the metadata and the page in a request.
 */
const pageData = cache((handle: string) =>
  unstable_cache(() => loadPublicPage(handle), ['link-public-page', handle], { revalidate: 60, tags: [linkPageTag(handle)] })(),
);

type Params = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { handle } = await params;
  const h = decodeURIComponent(handle).toLowerCase();
  if (!HANDLE_RE.test(h)) return {};
  const data = await pageData(h).catch(() => null);
  if (!data) return { title: 'Page not found' };
  const name = data.page.title.trim() || `@${h}`;
  const avatar = data.page.avatar_media_id ? data.images[data.page.avatar_media_id] : undefined;
  // No bio: the title under the name (lib/linkProfile) describes the page instead.
  const about = (data.page.bio.trim() || cleanProfile(data.page.profile).headline || '').slice(0, 160);
  return {
    // Absolute: the root layout's '%s · Sosial' template would add a second Sosial.
    title: { absolute: `${name} | Sosial: All links in 1` },
    description: about || `${name}'s links`,
    alternates: { canonical: `${SITE_URL}/@${h}` },
    openGraph: { title: name, description: about, url: `${SITE_URL}/@${h}`, images: avatar ? [avatar] : undefined },
  };
}

/** A link-in-bio page, served at <site>/@handle (middleware rewrites to /u/handle). */
export default async function PublicLinkPage({ params }: Params) {
  const { handle } = await params;
  const h = decodeURIComponent(handle).toLowerCase();
  if (!HANDLE_RE.test(h)) notFound();
  const data = await pageData(h);
  if (!data) notFound();
  return (
    <>
      <LinkPageView
        page={data.page}
        blocks={data.blocks}
        images={data.images}
        dims={data.dims}
        latest={data.latest}
        verified={data.verified}
        hrefFor={(b, item) => `/u/go/${b.id}?p=${data.page.id}${item === undefined ? '' : `&i=${item}`}`}
      />
      <LinkViewBeacon pageId={data.page.id} />
      <LinkOrderThanks pageId={data.page.id} />
    </>
  );
}
