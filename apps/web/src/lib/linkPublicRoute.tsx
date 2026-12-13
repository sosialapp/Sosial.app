import 'server-only';
import type { Metadata } from 'next';
import { cache } from 'react';
import { unstable_cache } from 'next/cache';
import LinkPageView from '@/components/LinkPageView';
import LinkViewBeacon from '@/components/LinkViewBeacon';
import LinkOrderThanks from '@/components/LinkOrderThanks';
import { formHandleByCode, linkPageTag, loadPublicPage, type PublicPage } from '@/lib/linkPageServer';
import { SITE_URL } from '@/lib/seo';
import { cleanProfile, isFormPage, pagePath, SHARE_SIZE } from '@/lib/linkProfile';

/**
 * What both public addresses of a page share: <site>/@handle
 * (app/u/[handle]) and, for a form page, <site>/f/<code> (app/f/[code], p242).
 */

/**
 * The page's data, kept for a minute across visits (the site's layout reads
 * the language cookie, so the page itself renders per request; this keeps
 * that render from going to the database). Publishing clears it at once
 * (api/link/release). Keeping it also keeps the signed image addresses the
 * same between visits, so browsers reuse the images they already have.
 * cache() shares one load between the metadata and the page in a request.
 */
export const publicPageData = cache((handle: string) =>
  unstable_cache(() => loadPublicPage(handle), ['link-public-page', handle], { revalidate: 60, tags: [linkPageTag(handle)] })(),
);

/** The handle behind a form code, kept for a minute (a code never changes; the page can be unpublished). */
export const formCodeHandle = cache((code: string) =>
  unstable_cache(() => formHandleByCode(code), ['link-form-code', code], { revalidate: 60 })(),
);

/** The page's title, description and share card, with its canonical address. */
export function publicPageMetadata(data: PublicPage): Metadata {
  const prof = cleanProfile(data.page.profile);
  const form = isFormPage(prof) ? data.blocks.find((b) => b.visible && b.kind === 'form') : undefined;
  const path = pagePath(data.page);
  // A form page never names its handle: the form's title stands in when the page has no name.
  const name = data.page.title.trim() || (form ? form.title.trim() || 'Form' : `@${data.page.handle}`);
  const avatar = data.page.avatar_media_id ? data.images[data.page.avatar_media_id] : undefined;
  // No bio: the title under the name (lib/linkProfile) describes the page instead.
  const about = (data.page.bio.trim() || prof.headline || '').slice(0, 160);
  // The owner's own share preview (p229) wins over the page's name, bio and picture.
  const share = prof.share ?? {};
  // A form page is shared as its form: the form's title, intro and banner come next.
  const banner = form?.media_id ? data.images[form.media_id] : undefined;
  const shareImg = share.media_id ? data.images[`og:${share.media_id}`] : undefined;
  const ogTitle = share.title || form?.title.trim() || name;
  const ogDesc = share.desc || form?.subtitle.trim().slice(0, 160) || about;
  return {
    // Absolute: the root layout's '%s · Sosial' template would add a second Sosial.
    title: { absolute: `${name} | Sosial: All links in 1` },
    description: about || (form ? ogDesc || `${name}` : `${name}'s links`),
    alternates: { canonical: `${SITE_URL}${path}` },
    openGraph: {
      title: ogTitle,
      description: ogDesc,
      url: `${SITE_URL}${path}`,
      images: shareImg ? [{ url: shareImg, width: SHARE_SIZE.width, height: SHARE_SIZE.height, alt: ogTitle }] : banner ? [{ url: banner, alt: ogTitle }] : avatar ? [avatar] : undefined,
    },
    twitter: shareImg || banner
      ? { card: 'summary_large_image', title: ogTitle, description: ogDesc, images: [(shareImg ?? banner)!] }
      : { card: 'summary', title: ogTitle, description: ogDesc, images: avatar ? [avatar] : undefined },
  };
}

/** The page itself, its view beacon and the order thank-you. */
export function PublicPageBody({ data }: { data: PublicPage }) {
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
