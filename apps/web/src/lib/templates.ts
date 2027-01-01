/** Templates as the pages see them (p375): what the database gives, their state in words, and ready-made ones to start from. */
import { edgeErrorBody } from '@/lib/functions';
import { createClient } from '@/lib/supabase/client';
import { costText } from '@/lib/whatsapp';
import { exampleFor, blanksIn, stopLabel, type StoredTemplate, type TemplateButton, type TemplateCategory, type TemplateDraft } from '@/lib/whatsappTemplates';

export interface TemplateFile {
  type: 'image' | 'video' | 'audio' | 'document';
  mime: string;
  name: string;
  size: number;
  path: string;
}
export interface Template extends StoredTemplate {
  id: string;
  category: string;
  status: string;
  reason?: string | null;
  advice?: string | null;
  quality?: string | null;
  /** Meta will move it to this category. */
  next?: string | null;
  file: TemplateFile | null;
  createdAt?: string;
}
export interface TemplatePrices { market: string; currency: string; marketing: number | null; utility: number | null }
export interface TemplatesData {
  id: string;
  name: string | null;
  phone: string | null;
  status: string;
  canManage: boolean;
  prices: TemplatePrices;
  templates: Template[];
}
/** What can go out in one chat, as whatsapp_chat_templates gives it. */
export interface ChatTemplates {
  channelId: string;
  name: string | null;
  open: boolean;
  promo: 'yes' | 'no' | null;
  canManage: boolean;
  prices: TemplatePrices;
  waiting: number;
  templates: Template[];
}

export const CATEGORY_NAMES: Record<string, string> = { utility: 'Update', marketing: 'Promotion', authentication: 'Login code' };

export type Tone = 'good' | 'wait' | 'bad' | 'off';
export function stateOf(status: string): { label: string; tone: Tone } {
  switch (status) {
    case 'approved': return { label: 'Approved', tone: 'good' };
    case 'pending': return { label: 'Meta is checking', tone: 'wait' };
    case 'rejected': return { label: 'Refused', tone: 'bad' };
    case 'paused': return { label: 'Paused', tone: 'bad' };
    case 'disabled': return { label: 'Switched off', tone: 'bad' };
    default: return { label: status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, ' '), tone: 'off' };
  }
}
/** Where its photo can be seen, when Sosial has it (api/crm/file checks who asks). */
export const templatePhoto = (channelId: string, t: Pick<Template, 'id' | 'file'>): string | null =>
  t.file?.type === 'image' ? `/api/crm/file?number=${channelId}&template=${t.id}&at=${encodeURIComponent(t.file.path.slice(-12))}` : null;
export const canChange = (status: string): boolean => ['approved', 'rejected', 'paused'].includes(status);

export function priceText(p: TemplatePrices, category: string): string | null {
  const n = category === 'marketing' ? p.marketing : p.utility;
  return n === null || n === undefined ? null : costText(Number(n), p.currency);
}

/** What the server function answered, or why it did not. */
export async function askTemplates(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string; at?: string }> {
  const { data, error } = await createClient().functions.invoke('whatsapp-templates', { body });
  if (error) return { ok: false, error: (await edgeErrorBody(error)) ?? 'Something went wrong. Try again.' };
  return (data as { ok: boolean; error?: string; at?: string } | null) ?? { ok: false, error: 'Something went wrong. Try again.' };
}

/* --------------------------------- starters -------------------------------- */

export interface Starter {
  key: string;
  name: string;
  category: TemplateCategory;
  en: string;
  ms: string;
  footer?: string;
  buttons?: (ms: boolean) => TemplateButton[];
  stop?: boolean;
}
export const STARTERS: Starter[] = [
  {
    key: 'answer', name: 'Answer a question', category: 'utility',
    en: 'Hi {{name}}, you asked us about {{product}}. We have the answer now. Reply to this message and we will tell you more.',
    ms: 'Hai {{name}}, anda bertanya tentang {{product}}. Kami sudah ada jawapannya. Balas mesej ini dan kami akan terangkan.',
    buttons: (ms) => [{ type: 'reply', text: ms ? 'Ya, beritahu saya' : 'Yes, tell me' }],
  },
  {
    key: 'ready', name: 'Order ready', category: 'utility',
    en: 'Hi {{name}}, your order {{order_number}} is ready to pick up. We are open until {{time}} today.',
    ms: 'Hai {{name}}, pesanan anda {{order_number}} sudah siap untuk diambil. Kami buka sehingga {{time}} hari ini.',
  },
  {
    key: 'booking', name: 'Booking reminder', category: 'utility',
    en: 'Hi {{name}}, this is a reminder of your booking on {{date}} at {{time}}. Can you still make it?',
    ms: 'Hai {{name}}, ini peringatan tempahan anda pada {{date}} pukul {{time}}. Anda masih boleh datang?',
    buttons: (ms) => [{ type: 'reply', text: ms ? 'Ya, saya datang' : 'Yes, I will come' }, { type: 'reply', text: ms ? 'Tukar masa' : 'Change the time' }],
  },
  {
    key: 'payment', name: 'Payment reminder', category: 'utility',
    en: 'Hi {{name}}, the payment of {{amount}} for order {{order_number}} is due on {{date}}. Reply here if you have paid already.',
    ms: 'Hai {{name}}, bayaran {{amount}} untuk pesanan {{order_number}} perlu dibuat sebelum {{date}}. Balas di sini jika anda sudah bayar.',
  },
  {
    key: 'new', name: 'New arrival', category: 'marketing', stop: true,
    en: 'Hi {{name}}, {{product}} just arrived. Want to see photos and the price? Press the button and we will send them.',
    ms: 'Hai {{name}}, {{product}} baru sahaja sampai. Nak tengok gambar dan harga? Tekan butang dan kami akan hantar.',
    buttons: (ms) => [{ type: 'reply', text: ms ? 'Tunjukkan' : 'Show me' }],
  },
  {
    key: 'offer', name: 'Offer with a code', category: 'marketing', stop: true,
    en: 'Hi {{name}}, here is something for you: use the code below before {{date}} and pay less on your next order.',
    ms: 'Hai {{name}}, ada sesuatu untuk anda: guna kod di bawah sebelum {{date}} dan bayar kurang untuk pesanan seterusnya.',
    buttons: () => [{ type: 'code', code: 'THANKYOU' }],
  },
  {
    key: 'back', name: 'We miss you', category: 'marketing', stop: true,
    en: 'Hi {{name}}, it has been a while! Is there anything we can help you with? Reply to this message, we are happy to hear from you.',
    ms: 'Hai {{name}}, lama tak jumpa! Ada apa-apa yang boleh kami bantu? Balas sahaja mesej ini, kami gembira mendengar daripada anda.',
  },
];

export function emptyDraft(language = 'en'): TemplateDraft {
  return { name: '', language, category: 'utility', header: { kind: 'none', text: '' }, body: '', footer: '', buttons: [], examples: {} };
}
/** Starters exist in English and Malay; other languages begin with the English words. */
export function starterDraft(s: Starter, language: string): TemplateDraft {
  const ms = language === 'ms';
  const body = ms ? s.ms : s.en;
  return {
    ...emptyDraft(language), name: s.name, category: s.category, body, footer: s.footer ?? '',
    buttons: [...(s.buttons?.(ms) ?? []), ...(s.stop ? [{ type: 'reply' as const, text: stopLabel(language) }] : [])],
    examples: Object.fromEntries(blanksIn(body).map((k) => [k, exampleFor(k)])),
  };
}
