/** Shops in the CRM (p381): what the Apps page shows, and the address someone typed. No server code in here. */

export interface CrmShop {
  id: string;
  name: string;
  url: string;
  error: 'key' | 'down' | 'odd' | null;
  /** Null: the older orders are still coming in. */
  synced_at: string | null;
  orders: number;
  last_at: string | null;
}
/** crm_apps */
export interface CrmApps {
  can_manage: boolean;
  shops: CrmShop[];
}

/** "Kedai.com/shop/" is https://kedai.com/shop. Null when it is no address. */
export function cleanShopUrl(typed: string): string | null {
  const t = typed.trim();
  if (!t || /\s/.test(t) || t.length > 300) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
  // Copied from the browser while they were in their dashboard or on a product page's settings.
  const path = u.pathname.replace(/\/(wp-admin|wp-login\.php|wp-json)(\/.*)?$/i, '').replace(/\/+$/, '');
  return `https://${u.host}${path}`;
}

/** "kedai.com" */
export const shopHost = (url: string): string => url.replace(/^https:\/\/(www\.)?/, '');

const HOUR = 3_600_000;

/** What is wrong, in words. A shop that is away for a moment is not worth a word. */
export function shopProblem(s: Pick<CrmShop, 'error' | 'synced_at'>, now = Date.now()): { text: string; again: boolean } | null {
  if (s.error === 'key') return { text: 'Your shop does not let Sosial in any more. Connect it again.', again: true };
  if (!s.error || (s.synced_at && now - Date.parse(s.synced_at) < 6 * HOUR)) return null;
  return s.error === 'down'
    ? { text: 'Your shop does not answer. Sosial tries again every hour.', again: false }
    : { text: 'Your shop answers something Sosial cannot read. Check that WooCommerce is still switched on.', again: false };
}

/** WooCommerce's own keys look like this. */
export const isShopKey = (key: string, kind: 'ck' | 'cs'): boolean => new RegExp(`^${kind}_[0-9a-f]{40}$`).test(key);
