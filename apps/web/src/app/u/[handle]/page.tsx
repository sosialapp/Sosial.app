import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { HANDLE_RE } from '@/lib/linkPage';
import { pagePath } from '@/lib/linkProfile';
import { publicPageData, publicPageMetadata, PublicPageBody } from '@/lib/linkPublicRoute';

/** Re-read at most once a minute; signed image URLs last two days. */
export const revalidate = 60;

type Params = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { handle } = await params;
  const h = decodeURIComponent(handle).toLowerCase();
  if (!HANDLE_RE.test(h)) return {};
  const data = await publicPageData(h).catch(() => null);
  if (!data) return { title: 'Page not found' };
  return publicPageMetadata(data);
}

/**
 * A link-in-bio page, served at <site>/@handle (middleware rewrites to
 * /u/handle). A form page lives at <site>/f/<code> (p242): its old
 * @handle address sends visitors there, so links shared before keep working.
 */
export default async function PublicLinkPage({ params }: Params) {
  const { handle } = await params;
  const h = decodeURIComponent(handle).toLowerCase();
  if (!HANDLE_RE.test(h)) notFound();
  const data = await publicPageData(h);
  if (!data) notFound();
  const path = pagePath(data.page);
  if (path.startsWith('/f/')) permanentRedirect(path);
  return <PublicPageBody data={data} />;
}
