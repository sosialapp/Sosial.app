import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FORM_CODE_RE } from '@/lib/linkProfile';
import { formCodeHandle, publicPageData, publicPageMetadata, PublicPageBody } from '@/lib/linkPublicRoute';

/** Re-read at most once a minute; signed image URLs last two days. */
export const revalidate = 60;

type Params = { params: Promise<{ code: string }> };

/** The published form page behind a code, or null. */
async function load(code: string) {
  if (!FORM_CODE_RE.test(code)) return null;
  const handle = await formCodeHandle(code);
  return handle ? publicPageData(handle) : null;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { code } = await params;
  const data = await load(code).catch(() => null);
  if (!data) return { title: 'Form not found' };
  return publicPageMetadata(data);
}

/**
 * A form page at <site>/f/<code> (p242): 8 random letters and digits the
 * database gave the page, so the address doesn't say who made the form.
 */
export default async function PublicFormPage({ params }: Params) {
  const { code } = await params;
  const data = await load(code);
  if (!data) notFound();
  return <PublicPageBody data={data} />;
}
