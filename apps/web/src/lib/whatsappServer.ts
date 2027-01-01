/**
 * Hidden until Meta approves the app (p364): only the accounts whose confirmed
 * email is in WHATSAPP_TESTERS (comma separated) see the WhatsApp page. An
 * empty list means nobody. WHATSAPP_OPEN=1 opens it to every team with the CRM.
 * The whatsapp-connect function checks the same two settings again.
 */
export function whatsappOpenTo(user: { email?: string | null; email_confirmed_at?: string | null } | null): boolean {
  if (process.env.WHATSAPP_OPEN === '1') return true;
  const testers = (process.env.WHATSAPP_TESTERS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return !!user?.email && !!user.email_confirmed_at && testers.includes(user.email.toLowerCase());
}
