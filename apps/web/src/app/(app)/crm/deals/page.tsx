import { redirect } from 'next/navigation';

/** Deals had a page of their own until p378. What someone may buy is on their card now. */
export default function DealsPage() {
  redirect('/crm/leads');
}
