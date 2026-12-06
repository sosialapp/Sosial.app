import { redirect } from 'next/navigation';

/** The content bank lives in the Post hub now. */
export default function ContentBankPage() {
  redirect('/post-bank');
}
