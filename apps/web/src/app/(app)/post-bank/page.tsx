import HubPage from '../post/hub-page';

export const metadata = { title: 'Content bank' };

export const dynamic = 'force-dynamic';

/** Content bank tab of the Post hub at its own URL. */
export default async function PostBankPage() {
  return <HubPage tab="bank" />;
}
