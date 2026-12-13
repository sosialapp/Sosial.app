import type { Metadata } from 'next';
import LinkPreviewClient from './LinkPreviewClient';

export const metadata: Metadata = {
  title: { absolute: 'Page preview | Sosial' },
  robots: { index: false, follow: false },
};

/**
 * The phone app's profile-link preview. The app opens this page in a web
 * view and hands it the unsaved draft, so the preview is drawn by the very
 * same LinkPageView as the live page (<site>/@handle): what you see in
 * the app is what visitors get. Nothing is loaded from the database here.
 */
export default function LinkPreviewPage() {
  return <LinkPreviewClient />;
}
