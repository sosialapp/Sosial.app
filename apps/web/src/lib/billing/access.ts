/** Who may change a workspace's billing: start a checkout, cancel or resume
 *  the subscription, or open the Stripe portal (invoices, card, cancellation).
 *
 *  The owner always may. An admin may only when the owner switched on
 *  "Can manage billing" for them on the Team page (workspace_members
 *  .can_manage_billing, p148). Members never may. */
export function canManageBilling(role: string | null | undefined, adminAllowed = false): boolean {
  if (role === 'owner') return true;
  if (role === 'admin') return adminAllowed === true;
  return false;
}

export const BILLING_FORBIDDEN =
  'Only the workspace owner, or an admin the owner allowed, can manage billing.';
