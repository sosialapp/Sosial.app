/** The WhatsApp page (p364): what whatsapp_overview gives, and what it means. */
import { money } from '@/lib/crm';

export interface WhatsappNumber {
  id: string;
  phoneId: string;
  name: string | null;
  phone: string | null;
  status: 'connected' | 'inactive' | 'expired' | 'error';
  error: string | null;
  month: string;
  freeUsed: number;
  charged: number;
  cost: number;
  currency: string;
  /** Still used in the WhatsApp Business app on a phone. */
  onPhone: boolean;
  card: boolean | null;
  verified: string | null;
  health: { state: string; why?: string } | null;
  firstAt: string | null;
  history: string | null;
  historyPercent: number | null;
  wabaId: string | null;
  /** Automatic replies are switched on (p372). */
  auto?: boolean;
}

export interface WhatsappOverview {
  /** Null: no limit. */
  limit: number | null;
  used: number;
  numbers: WhatsappNumber[];
}

/** Automatic replies of one number (p372), as whatsapp_auto_get gives them. */
export interface WhatsappAuto {
  id: string;
  name: string | null;
  phone: string | null;
  status: string;
  on: boolean;
  /** Null: never saved. Read it with readConfig (lib/whatsappRules). */
  config: unknown;
  savedAt: string | null;
  canManage: boolean;
  freeUsed: number;
  /** This month, by reply; also 'person' and 'stop'. */
  sent: Record<string, number>;
}

/** May an automatic reply go out in this chat? As whatsapp_auto_state says. */
export interface AutoState {
  state: 'off' | 'on' | 'customer' | 'person' | 'team' | 'quiet';
  until?: string;
}

export function autoText(s: AutoState, name: string | null): { text: string; button: string } | null {
  const who = name || 'This customer';
  switch (s.state) {
    case 'on': return { text: 'Automatic replies are on in this chat.', button: 'Stop here' };
    case 'quiet': {
      const until = new Date(s.until ?? 0);
      const today = until.toDateString() === new Date().toDateString();
      const time = until.toLocaleString(undefined, { ...(today ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit' });
      const long = until.getTime() - Date.now() > 6 * 86_400_000;
      return { text: long ? 'A person answered, so automatic replies are quiet.' : `A person answered, so automatic replies are quiet until ${time}.`, button: 'Start now' };
    }
    case 'person': return { text: `${who} wants to talk to a person. Automatic replies are stopped.`, button: 'Start again' };
    case 'customer': return { text: `${who} asked for no automatic replies.`, button: 'Start again' };
    case 'team': return { text: 'Automatic replies are stopped in this chat.', button: 'Start again' };
    default: return null;
  }
}

/** Meta gives each number this many free replies a month. */
export const FREE_REPLIES = 1000;
export const WHATSAPP_MANAGER = 'https://business.facebook.com/wa/manage/home/';
export const VERIFY_BUSINESS = 'https://business.facebook.com/settings/security';

export interface Step {
  key: 'connected' | 'card' | 'verified' | 'first';
  label: string;
  note: string;
  done: boolean;
  href?: string;
  action?: string;
}

export function setupSteps(n: WhatsappNumber): Step[] {
  const waiting = n.verified === 'pending' || n.verified === 'pending_submission' || n.verified === 'pending_need_more_info';
  return [
    { key: 'connected', label: 'Number connected', note: n.status === 'connected' ? 'Messages come in and go out.' : 'Not connected right now.', done: n.status === 'connected' },
    {
      key: 'card', label: 'Card added at Meta', done: n.card === true, href: WHATSAPP_MANAGER, action: 'Add card',
      note: n.card ? 'Meta can charge for replies after the free ones.' : 'Without a card, Meta stops your replies after the free ones are used.',
    },
    {
      key: 'verified', label: 'Business verified by Meta', done: n.verified === 'verified', href: VERIFY_BUSINESS, action: waiting ? 'Open' : 'Verify',
      note: n.verified === 'verified' ? 'Done.' : waiting ? 'Meta is checking your business.' : 'You can answer customers without it. Meta asks for it before you can send more.',
    },
    { key: 'first', label: 'First message received', note: n.firstAt ? 'It works.' : 'Send a message to this number from another phone to test it.', done: !!n.firstAt },
  ];
}

/** What is wrong with this number right now, if anything. */
export function problemOf(n: WhatsappNumber): { text: string; reconnect: boolean } | null {
  if (n.status === 'expired' || n.status === 'error') return { text: n.error || 'WhatsApp disconnected this number. Connect it again.', reconnect: true };
  if (n.status === 'inactive') return { text: 'This number is paused. Switch it on again to answer customers.', reconnect: true };
  if (n.health?.state === 'BLOCKED') return { text: n.health.why || 'Meta blocked sending from this number. Open WhatsApp Manager to see why.', reconnect: false };
  return null;
}

export const freeText = (n: Pick<WhatsappNumber, 'freeUsed'>): string =>
  `${n.freeUsed.toLocaleString('en')} of ${FREE_REPLIES.toLocaleString('en')} free replies used`;

/** Small amounts must not read as nothing: 0.004 is "less than $0.01". */
export function costText(cost: number, currency: string): string {
  return cost > 0 && cost < 0.01 ? `less than ${money(0.01, currency)}` : money(Math.round(cost * 100) / 100, currency);
}

export function historyText(n: Pick<WhatsappNumber, 'history' | 'historyPercent' | 'onPhone'>): string | null {
  switch (n.history) {
    case 'waiting': return 'Your older chats are on the way. This can take a while.';
    case 'importing': return `Older chats: ${n.historyPercent ?? 0}% imported.`;
    case 'declined': return 'Older chats were not shared, so only new messages show here.';
    case 'failed': return 'WhatsApp could not share your older chats. New messages show here.';
    default: return n.onPhone && !n.history ? 'Your older chats did not come in.' : null;
  }
}

/** Meta can still be asked for the older chats: it was never asked, or it said no. */
export const canAskHistory = (n: Pick<WhatsappNumber, 'history' | 'onPhone' | 'status'>): boolean =>
  n.onPhone && n.status === 'connected' && (!n.history || n.history === 'failed');

/* ------------------------------- Meta's window ---------------------------- */

export interface SignupEvent {
  kind: 'finish' | 'cancel' | 'error';
  wabaId?: string;
  phoneId?: string;
  error?: string;
}

/** Meta's window talks to the page with messages; everything else is ignored. */
export function readSignup(origin: string, data: unknown): SignupEvent | null {
  let host = '';
  try {
    const u = new URL(origin);
    host = u.protocol === 'https:' ? u.hostname : '';
  } catch {
    return null;
  }
  if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return null;
  let msg: { type?: unknown; event?: unknown; data?: Record<string, unknown> } | null = null;
  try {
    msg = typeof data === 'string' ? JSON.parse(data) : (data as typeof msg);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object' || msg.type !== 'WA_EMBEDDED_SIGNUP') return null;
  const d = msg.data ?? {};
  const event = String(msg.event ?? '');
  const id = (v: unknown) => (/^\d{5,25}$/.test(String(v ?? '')) ? String(v) : undefined);
  if (event.startsWith('FINISH')) return { kind: 'finish', wabaId: id(d.waba_id), phoneId: id(d.phone_number_id) };
  if (event === 'ERROR' || d.error_message) return { kind: 'error', error: String(d.error_message ?? '').slice(0, 300) || 'Meta could not finish. Try again.' };
  return event === 'CANCEL' ? { kind: 'cancel' } : null;
}

/* ----------------------------------- files -------------------------------- */

/** One file in a chat. Other networks only have `url`. */
export interface ChatFile {
  url?: string;
  type?: string;
  media_id?: string;
  mime?: string;
  name?: string;
  size?: number;
  state?: 'waiting' | 'ready' | 'failed' | 'sending';
  error?: string;
  voice?: boolean;
}

export const fileHref = (messageId: string, f: ChatFile, save = false): string =>
  `/api/crm/file?message=${encodeURIComponent(messageId)}&file=${encodeURIComponent(f.media_id ?? '')}${save ? '&save=1' : ''}`;

/** What a saved chat file is called: its own name, or its kind and day. */
export function saveName(f: { type?: string; name?: string; path?: string }, sentAt: string): string {
  if (f.name) return f.name;
  const end = /\.[a-z0-9]{1,5}$/i.exec(f.path ?? '')?.[0] ?? '';
  return `whatsapp-${(KIND[f.type ?? ''] ?? 'File').toLowerCase()}-${sentAt.slice(0, 10)}${end}`;
}

export function sizeText(bytes: number | undefined): string {
  if (!bytes) return '';
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const KIND: Record<string, string> = { image: 'Photo', video: 'Video', audio: 'Audio', document: 'Document', sticker: 'Sticker', placeholder: 'File' };
export const fileKind = (f: ChatFile): string => (f.voice ? 'Voice message' : KIND[f.type ?? ''] ?? 'Attachment');

/** Look for something a script puts in place by itself. Null when it takes too long. */
export async function whenReady<T>(look: () => T | null, tries = 200, gap = 50): Promise<T | null> {
  for (let i = 0; i < tries; i++) {
    const got = look();
    if (got) return got;
    await new Promise((r) => setTimeout(r, gap));
  }
  return look();
}

export const WHATSAPP_LABEL = 'WhatsApp Business';

/** The search box on the Channels page looks at the WhatsApp card too. */
export function matchesWhatsapp(numbers: Pick<WhatsappNumber, 'name' | 'phone'>[], query: string): boolean {
  const q = query.trim().toLowerCase();
  const digits = q.replace(/[\s()+-]/g, '');
  return (
    WHATSAPP_LABEL.toLowerCase().includes(q) ||
    numbers.some((n) => !!n.name?.toLowerCase().includes(q) || (/^\d+$/.test(digits) && !!n.phone?.replace(/\D/g, '').includes(digits)))
  );
}
