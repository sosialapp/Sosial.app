import { redirect } from 'next/navigation';

/** The app has no public home page: members land on the dashboard, and the
 *  middleware sends signed-out visitors to /login. */
export default function Home() {
  redirect('/dashboard');
}
