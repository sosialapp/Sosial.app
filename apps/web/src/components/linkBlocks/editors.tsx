'use client';

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, Film, FlipHorizontal, GripVertical, HelpCircle, ImagePlus, LayoutGrid, Link2, Megaphone, Music, Plus, ShoppingBag, Trash2, Type, Users } from '@/components/icons';
import { ClipboardList, MapPin, Timer } from 'lucide-react';
import { BANNER_CTA_MAX, BANNER_SLIDES_MAX, type BannerLook, type BannerSlide, BLOCK_ITEMS_MAX, blockSpot, COUNTDOWN_DONE_MAX, COUNTDOWN_SPOTS, COUNTDOWN_STYLES, type CountdownStyle, type PageSpot, isShortMapsLink, MAP_ASPECTS, MAP_PLACE_MAX, mapEmbedSrc, placeFromInput, SHOP_CTA_MAX, SHOP_LAYOUTS, VIDEO_ASPECTS, FAQ_A_MAX, FAQ_Q_MAX, type FlipSide, type LinkBlockKind } from '@/lib/linkBlocks';
import { FORM_CONSENT_LABEL, cleanFormGate, formStatus, gateProblem, responsesCount, FORM_LIMIT_MAX, FORM_FIELD_TYPES, FORM_FIELDS_MAX, FORM_FILE_FIELDS_MAX, FORM_HELP_MAX, FORM_LABEL_MAX, FORM_OPTION_MAX, FORM_OPTIONS_MAX, FORM_PLACEHOLDER_MAX, FORM_SUBMIT_MAX, FORM_THANKS_MAX, isChoice, newField, type FormField, type FormFieldType } from '@/lib/linkForms';
import { embedFor, isShortSoundcloud, type LinkBlock } from '@/lib/linkPage';
import { Checkbox } from '@/components/linkEditor/controls';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { BRAND_ICONS } from '@/lib/linkBlockStyle';
import { formatBytes, fromMinor, MAX_SELL_FILES, minAmount, formatPrice, SELL_CURRENCIES, sellProblem, toMinor, type ProductSell, type SellCurrency, type SellFile } from '@/lib/linkSelling';
import { uploadSellFile } from '@/lib/linkFileUpload';
import { dropIndex, rowShift, type DragLines } from '@/lib/linkDrag';

/**
 * Each kind of link page block's settings form (the block registry's editor
 * part; definitions in lib/linkBlocks, rendering in ./views). The editor's
 * row shell (Delete / Cancel / Save) wraps whichever form the kind names.
 */

export interface BlockEditorProps {
  edit: LinkBlock;
  set: (patch: Partial<LinkBlock>) => void;
  /** Signed image URLs by media id. */
  images: Record<string, string>;
  /** Pick the block's picture (product photo, flip front). */
  onPhoto: () => void;
  /** Pick its second picture (flip back). */
  onPhoto2: () => void;
  /** Pick the photo of the product at this index (collection). */
  onItemPhoto: (i: number) => void;
  /** Pick the picture of the banner slide at this index (one past the last adds a slide). */
  onSlidePhoto?: (i: number) => void;
  /** Pick the picture or clip of the form question at this index. */
  onQuestionMedia?: (i: number) => void;
  /** Enter in a one-line field saves. */
  onSave: () => void;
}

/** The icon each kind shows in the editor's list. */
export const BLOCK_ICONS: Record<LinkBlockKind, typeof Link2> = {
  link: Link2, product: ShoppingBag, embed: Music, social: Users, header: Type, faq: HelpCircle, dropdown: ChevronDown, flip: FlipHorizontal, banner: Megaphone, video: Film, collection: LayoutGrid, image: ImagePlus, form: ClipboardList, map: MapPin, countdown: Timer,
};

/**
 * The simple kinds' form: a button (link), a player (embed), a social icon,
 * a section title (header) and a product. Each shows only its fields.
 */
function BasicFields({ edit, set, images, onPhoto, onSave }: BlockEditorProps) {
  // A short SoundCloud share link counts: it saves as the full address, which plays.
  const embedOk = edit.kind !== 'embed' || !edit.url || isShortSoundcloud(edit.url) || !!embedFor(/^https?:/i.test(edit.url) ? edit.url : `https://${edit.url}`);
  // Sold on the page: checkout replaces the buy link, and the price is the amount charged.
  const selling = edit.kind === 'product' && !!edit.data?.sell;
  return (
        <div className="flex gap-3">
          {edit.kind === 'product' ? (
            <button type="button" onClick={onPhoto} className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink" aria-label="Product photo">
              {edit.media_id && images[edit.media_id] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={images[edit.media_id]} alt="" className="h-full w-full object-cover" />
              ) : (
                <span className="flex flex-col items-center gap-1 text-[11px] font-semibold"><ImagePlus className="h-5 w-5" aria-hidden="true" />Photo</span>
              )}
            </button>
          ) : null}
          <div className="min-w-0 flex-1 space-y-2">
            {edit.kind !== 'social' ? (
              <input
                id="lp-edit-title"
                autoFocus
                value={edit.title}
                onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
                onKeyDown={(e) => { if (e.key === 'Enter') onSave(); }}
                placeholder={edit.kind === 'header' ? 'Title, e.g. My shop' : edit.kind === 'product' ? 'Product name' : 'Button text'}
                className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
            ) : null}
            {edit.kind !== 'header' && !selling ? (
              <input
                id="lp-edit-url"
                autoFocus={edit.kind === 'social' && edit.data?.email === undefined}
                value={edit.url ?? ''}
                onChange={(e) => set({ url: e.target.value, data: edit.data?.email ? { ...edit.data, email: undefined } : edit.data })}
                onKeyDown={(e) => { if (e.key === 'Enter') onSave(); }}
                placeholder={edit.kind === 'product' ? 'Your buy link: Stripe, PayPal, Shopee…' : edit.kind === 'embed' ? 'A YouTube, Spotify, TikTok or Instagram link…' : edit.kind === 'social' ? 'Profile link: https://' : 'https://'}
                inputMode="url"
                className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
            ) : null}
            {edit.kind === 'social' ? (
              <>
                <input
                  id="lp-edit-email"
                  autoFocus={edit.data?.email !== undefined}
                  value={edit.data?.email ?? ''}
                  onChange={(e) => set({ url: '', data: { ...edit.data, email: e.target.value.slice(0, 200) } })}
                  onKeyDown={(e) => { if (e.key === 'Enter') onSave(); }}
                  placeholder="or email: you@example.com"
                  inputMode="email"
                  aria-label="Email address"
                  className="h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
                />
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-ink">Logo</p>
                  <div className="grid grid-cols-8 gap-1 rounded-xl bg-surface p-1.5" role="radiogroup" aria-label="Social logo">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!edit.data?.icon}
                      onClick={() => set({ data: { ...edit.data, icon: undefined } })}
                      className={`col-span-2 grid h-8 place-items-center rounded-full text-[11px] font-semibold transition ${!edit.data?.icon ? 'bg-card text-ink ring-2 ring-accent' : 'text-soft hover:bg-card hover:text-ink'}`}
                    >
                      Auto
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={edit.data?.icon === 'custom'}
                      aria-label="Custom icon picture"
                      title="Custom icon picture"
                      onClick={onPhoto}
                      className={`col-span-2 grid h-8 place-items-center overflow-hidden rounded-full text-[11px] font-semibold transition ${edit.data?.icon === 'custom' ? 'bg-card text-ink ring-2 ring-accent' : 'text-soft hover:bg-card hover:text-ink'}`}
                    >
                      {edit.data?.icon === 'custom' && edit.data?.icon_media_id && images[edit.data.icon_media_id] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={images[edit.data.icon_media_id]} alt="" className="h-6 w-6 rounded object-cover" />
                      ) : 'Custom'}
                    </button>
                    {BRAND_ICONS.map((name) => {
                      const on = edit.data?.icon === name;
                      return (
                        <button
                          key={name}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          aria-label={name}
                          title={name}
                          onClick={() => set({ data: { ...edit.data, icon: name } })}
                          className={`grid aspect-square place-items-center rounded-lg ${on ? 'bg-card ring-2 ring-accent' : 'hover:bg-card'}`}
                        >
                          <BrandIcon provider={name as BrandProvider} className="h-4 w-4" />
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-ink">Logo colour</p>
                  <div role="radiogroup" aria-label="Logo colour" className="grid grid-cols-4 gap-1.5 rounded-full bg-surface p-1">
                    {([
                      ['page', 'Page'],
                      ['black', 'Black'],
                      ['white', 'White'],
                      ['brand', 'Brand'],
                    ] as const).map(([tone, label]) => {
                      const on = (edit.style?.brand ?? 'page') === tone;
                      return (
                        <button
                          key={tone}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          onClick={() => set({ style: { ...edit.style, brand: tone === 'page' ? undefined : tone } })}
                          className={`h-8 rounded-full text-xs font-semibold transition ${on ? 'bg-ink text-card shadow-sm' : 'text-soft hover:bg-card hover:text-ink'}`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-muted">Page follows the icon row. Brand uses each platform’s own colour.</p>
                </div>
              </>
            ) : null}
            {edit.kind === 'product' ? (
              <div className="flex gap-2">
                {!selling ? <input id="lp-edit-price" value={edit.price} onChange={(e) => set({ price: e.target.value.slice(0, 40) })} placeholder="Price, e.g. RM49" className="h-11 w-36 rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40" /> : null}
                <input id="lp-edit-sub" value={edit.subtitle} onChange={(e) => set({ subtitle: e.target.value.slice(0, 300) })} placeholder="One line about it (optional)" className="h-11 min-w-0 flex-1 rounded-xl bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40" />
              </div>
            ) : null}
            {edit.kind === 'product' ? <SellFields key={edit.id} edit={edit} set={set} /> : null}
            {!embedOk ? <p className="text-xs text-faint">This link can’t play on the page, so it will show as a button.</p> : null}
          </div>
        </div>
  );
}

const FIELD = 'h-11 w-full rounded-xl bg-surface px-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40';

/** The currency a free-text price was written in ("RM49" → MYR), for switching selling on. */
function currencyFromText(price: string): SellCurrency {
  const t = price.trim().toUpperCase();
  const marks: [RegExp, SellCurrency][] = [
    [/^S\$|SGD/, 'sgd'], [/^A\$|AUD/, 'aud'], [/^RM|MYR/, 'myr'], [/^RP|IDR/, 'idr'], [/€|EUR/, 'eur'], [/£|GBP/, 'gbp'],
    [/฿|THB/, 'thb'], [/₱|PHP/, 'php'], [/₩|KRW/, 'krw'], [/¥|JPY/, 'jpy'], [/₹|INR/, 'inr'], [/₫|VND/, 'vnd'], [/\$|USD/, 'usd'],
  ];
  return marks.find(([re]) => re.test(t))?.[1] ?? 'usd';
}

/**
 * Selling a product on the page (p200): buyers pay by card through Stripe
 * Checkout on the seller's own account. The price is typed as text here and
 * kept as the smallest unit (cents, sen) in data.sell.
 */
function SellFields({ edit, set }: Pick<BlockEditorProps, 'edit' | 'set'>) {
  const sell = edit.data?.sell;
  const [text, setText] = useState(() => (sell && Number.isFinite(sell.amount) ? fromMinor(sell.amount, sell.currency) : ''));
  const patch = (next: Partial<ProductSell> | null) => {
    const data = { ...edit.data };
    if (next === null) return set({ data: (({ sell: _off, ...rest }) => rest)(data) });
    const merged = { ...(sell ?? { amount: NaN, currency: 'usd' }), ...next } as ProductSell;
    // The preview shows the price buyers will pay as it's typed.
    set({ data: { ...data, sell: merged }, ...(Number.isFinite(merged.amount) ? { price: formatPrice(merged.amount, merged.currency) } : {}) });
  };
  const turnOn = (on: boolean) => {
    if (!on) return patch(null);
    const currency = currencyFromText(edit.price);
    const guess = edit.price.replace(/[^\d.,]/g, '');
    const amount = guess ? toMinor(guess, currency) : null;
    setText(amount !== null ? fromMinor(amount, currency) : '');
    patch({ currency, amount: amount ?? NaN });
  };
  const problem = sell ? (text.trim() ? sellProblem(text, sell.currency) : 'Enter the price buyers pay.') : null;
  return (
    <div className="space-y-2 rounded-2xl border border-line p-3">
      <Checkbox
        checked={!!sell}
        onChange={turnOn}
        label="Sell on this page"
        hint="Buyers pay by card with Stripe, and the money goes to your Stripe account. Set up Get paid in Shop first."
      />
      {sell ? (
        <>
          <div className="flex gap-2">
            <select
              aria-label="Currency"
              value={sell.currency}
              onChange={(e) => {
                const currency = e.target.value as SellCurrency;
                patch({ currency, amount: toMinor(text, currency) ?? NaN });
              }}
              className="h-11 w-24 shrink-0 rounded-xl bg-surface px-2 text-sm font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
            >
              {SELL_CURRENCIES.map((c) => (
                <option key={c} value={c}>{c.toUpperCase()}</option>
              ))}
            </select>
            <input
              id="lp-edit-sell-price"
              value={text}
              inputMode="decimal"
              onChange={(e) => {
                const v = e.target.value.slice(0, 14);
                setText(v);
                patch({ amount: toMinor(v, sell.currency) ?? NaN });
              }}
              placeholder={`Price, e.g. ${fromMinor(minAmount(sell.currency) * 49, sell.currency)}`}
              aria-label="Price"
              aria-invalid={!!problem}
              className={FIELD}
            />
          </div>
          {problem ? <p className="text-xs font-semibold text-red-700">{problem}</p> : <p className="text-xs text-muted">Shown as {formatPrice(sell.amount, sell.currency)}.</p>}
          <Checkbox checked={!!sell.ship} onChange={(on) => patch({ ship: on ? true : undefined })} label="Ask for a shipping address" hint="For things you post. Buyers fill it in at checkout." />
          <input
            id="lp-edit-sell-delivery"
            value={sell.delivery ?? ''}
            onChange={(e) => patch({ delivery: e.target.value.slice(0, 2000) || undefined })}
            placeholder="Download link for digital goods (optional)"
            inputMode="url"
            aria-label="Download link"
            className={FIELD}
          />
          {sell.delivery && !/^https?:\/\/\S+$/i.test(sell.delivery.trim()) ? (
            <p className="text-xs font-semibold text-red-700">Start the download link with https://</p>
          ) : (
            <p className="text-[11px] text-muted">Only buyers see it, after paying. A Google Drive, Dropbox or any private link.</p>
          )}
          <SellFilesField edit={edit} set={set} />
        </>
      ) : null}
    </div>
  );
}

interface Uploading { key: string; name: string; progress: number; error?: string }

/**
 * Files buyers download after paying (p201), up to MAX_SELL_FILES. Uploads
 * run in the background; when one finishes it's added to the product as it
 * is then (the seller may have kept editing meanwhile).
 */
function SellFilesField({ edit, set }: Pick<BlockEditorProps, 'edit' | 'set'>) {
  const live = useRef(edit);
  live.current = edit;
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<Uploading[]>([]);
  const files = edit.data?.sell?.files ?? [];
  const room = MAX_SELL_FILES - files.length - uploading.filter((u) => !u.error).length;

  const putFiles = (next: SellFile[]) => {
    const now = live.current;
    const sell = now.data?.sell;
    if (!sell) return;
    const { files: _old, ...rest } = sell;
    void _old;
    set({ data: { ...now.data, sell: next.length ? { ...rest, files: next } : rest } });
  };
  const add = (list: FileList | null) => {
    if (!list) return;
    for (const file of Array.from(list).slice(0, Math.max(0, room))) {
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
      setUploading((u) => [...u, { key, name: file.name, progress: 0 }]);
      uploadSellFile(file, (progress) => setUploading((u) => u.map((x) => (x.key === key ? { ...x, progress } : x))))
        .then((done) => {
          setUploading((u) => u.filter((x) => x.key !== key));
          const current = live.current.data?.sell?.files ?? [];
          if (current.length < MAX_SELL_FILES) putFiles([...current, done]);
        })
        .catch((e: unknown) => {
          const error = e instanceof Error && e.message ? e.message : 'Upload failed. Try again.';
          setUploading((u) => u.map((x) => (x.key === key ? { ...x, error } : x)));
        });
    }
    if (input.current) input.current.value = '';
  };

  return (
    <div className="space-y-2 pt-1">
      <p className="text-xs font-bold text-ink">Files buyers download <span className="font-semibold text-faint">({files.length}/{MAX_SELL_FILES})</span></p>
      {files.length || uploading.length ? (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{f.name}</span>
                <span className="block text-[11px] text-muted">{formatBytes(f.size)}</span>
              </span>
              <RemoveItem label={`Remove ${f.name}`} onClick={() => putFiles((live.current.data?.sell?.files ?? []).filter((x) => x.id !== f.id))} />
            </li>
          ))}
          {uploading.map((u) => (
            <li key={u.key} className="rounded-xl bg-surface px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{u.name}</span>
                {u.error ? (
                  <RemoveItem label={`Dismiss ${u.name}`} onClick={() => setUploading((list) => list.filter((x) => x.key !== u.key))} />
                ) : (
                  <span className="text-[11px] font-semibold tabular-nums text-muted">{Math.round(u.progress * 100)}%</span>
                )}
              </div>
              {u.error ? (
                <p className="mt-1 text-xs font-semibold text-red-700">{u.error}</p>
              ) : (
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={`Uploading ${u.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u.progress * 100)}>
                  <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.max(3, u.progress * 100)}%` }} />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {room > 0 ? (
        <>
          <input ref={input} id="lp-edit-sell-files" type="file" multiple className="sr-only" onChange={(e) => add(e.target.files)} />
          <label htmlFor="lp-edit-sell-files" className="btn btn-ghost btn-sm cursor-pointer gap-1.5">
            <Plus className="h-4 w-4" aria-hidden="true" />Upload files
          </label>
        </>
      ) : null}
      <p className="text-[11px] text-muted">PDFs, e-books, presets, zips, audio or video. Only buyers can download them, after paying. Keep this open until uploads finish.</p>
    </div>
  );
}
/**
 * A textarea that grows with its text (up to GROW_MAX px, then it scrolls),
 * so a long answer is never shown half-scrolled with its first line cut.
 */
const GROW_MAX = 360;
function GrowArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const h = el.scrollHeight + (el.offsetHeight - el.clientHeight);
    el.style.height = `${Math.min(h, GROW_MAX)}px`;
    el.style.overflowY = h > GROW_MAX ? 'auto' : 'hidden';
  }, [props.value]);
  return <textarea ref={ref} {...props} />;
}

const AREA = 'w-full resize-y rounded-xl bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40';

/** A list row's remove button (FAQ questions, dropdown links). */
function RemoveItem({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink">
      <Trash2 className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** FAQ: an optional heading and question/answer pairs. */
function FaqFields({ edit, set }: BlockEditorProps) {
  const items = edit.data?.faq ?? [];
  const put = (faq: typeof items) => set({ data: { ...edit.data, faq } });
  return (
    <div className="space-y-3">
      <input
        id="lp-edit-title"
        autoFocus
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder="Heading (optional), e.g. Questions"
        className={FIELD}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface/60 px-3 py-2">
        <span id="lp-faq-align" className="text-sm font-semibold text-ink">Text alignment</span>
        <span className="inline-flex rounded-full bg-card p-0.5 text-xs font-semibold" role="radiogroup" aria-labelledby="lp-faq-align">
          {(['left', 'center', 'right'] as const).map((a) => {
            const on = (edit.style?.align ?? 'left') === a;
            return (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => set({ style: { ...(edit.style ?? {}), align: a === 'left' ? undefined : a } })}
                className={`rounded-full px-3 py-1 capitalize transition ${on ? 'bg-accent text-[#1C1A14] shadow-sm' : 'text-soft hover:text-ink'}`}
              >
                {a}
              </button>
            );
          })}
        </span>
      </div>
      <ol className="space-y-3">
        {items.map((it, i) => (
          <li key={i} className="flex gap-2 rounded-2xl bg-surface/60 p-2">
            <span className="w-5 shrink-0 pt-3 text-center text-xs font-bold text-faint">{i + 1}</span>
            <div className="min-w-0 flex-1 space-y-2">
              <input
                value={it.q}
                onChange={(e) => put(items.map((x, j) => (j === i ? { ...x, q: e.target.value.slice(0, FAQ_Q_MAX) } : x)))}
                placeholder="Question, e.g. Do you ship overseas?"
                aria-label={`Question ${i + 1}`}
                className={FIELD}
              />
              <GrowArea
                value={it.a}
                onChange={(e) => put(items.map((x, j) => (j === i ? { ...x, a: e.target.value.slice(0, FAQ_A_MAX) } : x)))}
                placeholder="Answer"
                aria-label={`Answer ${i + 1}`}
                rows={3}
                className={AREA}
              />
            </div>
            {items.length > 1 ? <RemoveItem label={`Remove question ${i + 1}`} onClick={() => put(items.filter((_, j) => j !== i))} /> : null}
          </li>
        ))}
      </ol>
      {items.length < BLOCK_ITEMS_MAX ? (
        <button type="button" onClick={() => put([...items, { q: '', a: '' }])} className="btn btn-ghost btn-sm">
          <Plus className="h-4 w-4" aria-hidden="true" />Add question
        </button>
      ) : null}
    </div>
  );
}

/** Dropdown: the button's text and the links it opens to. */
function DropdownFields({ edit, set }: BlockEditorProps) {
  const items = edit.data?.links ?? [];
  const put = (links: typeof items) => set({ data: { ...edit.data, links } });
  return (
    <div className="space-y-3">
      <input
        id="lp-edit-title"
        autoFocus
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder="Button text, e.g. Shop by category"
        className={FIELD}
      />
      <ol className="space-y-2">
        {items.map((it, i) => (
          <li key={i} className="flex items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <input
                value={it.title}
                onChange={(e) => put(items.map((x, j) => (j === i ? { ...x, title: e.target.value.slice(0, 120) } : x)))}
                placeholder="Title"
                aria-label={`Link ${i + 1} title`}
                className={FIELD}
              />
              <input
                value={it.url}
                onChange={(e) => put(items.map((x, j) => (j === i ? { ...x, url: e.target.value.slice(0, 2000) } : x)))}
                placeholder="https://"
                inputMode="url"
                aria-label={`Link ${i + 1} address`}
                className={FIELD}
              />
            </div>
            {items.length > 1 ? <RemoveItem label={`Remove link ${i + 1}`} onClick={() => put(items.filter((_, j) => j !== i))} /> : null}
          </li>
        ))}
      </ol>
      {items.length < BLOCK_ITEMS_MAX ? (
        <button type="button" onClick={() => put([...items, { title: '', url: '' }])} className="btn btn-ghost btn-sm">
          <Plus className="h-4 w-4" aria-hidden="true" />Add link
        </button>
      ) : null}
    </div>
  );
}

/** Flip card: each side is a picture or text. */
function FlipFields({ edit, set, images, onPhoto, onPhoto2 }: BlockEditorProps) {
  const side = (which: 'front' | 'back') => {
    const kind: FlipSide = edit.data?.[which] === 'image' ? 'image' : 'text';
    const mediaId = which === 'front' ? edit.media_id : edit.media2_id;
    const pic = mediaId ? images[mediaId] : undefined;
    const text = which === 'front' ? edit.title : edit.subtitle;
    const max = which === 'front' ? 120 : 300;
    return (
      <fieldset className="min-w-0 flex-1 space-y-2">
        <legend className="mb-2 flex w-full items-center justify-between gap-2 px-1">
          <span className="text-sm font-bold text-ink">{which === 'front' ? 'Front' : 'Back'}</span>
          <span className="inline-flex rounded-full bg-surface p-0.5 text-xs font-semibold" role="radiogroup" aria-label={`${which === 'front' ? 'Front' : 'Back'} shows`}>
            {(['image', 'text'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => set({ data: { ...edit.data, [which]: k } })}
                className={`rounded-full px-3 py-1 transition ${kind === k ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}
              >
                {k === 'image' ? 'Picture' : 'Text'}
              </button>
            ))}
          </span>
        </legend>
        {kind === 'image' ? (
          <button
            type="button"
            onClick={which === 'front' ? onPhoto : onPhoto2}
            className="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink"
            aria-label={`${which === 'front' ? 'Front' : 'Back'} picture`}
          >
            {pic ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={pic} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="flex flex-col items-center gap-1 text-xs font-semibold"><ImagePlus className="h-6 w-6" aria-hidden="true" />Pick a picture</span>
            )}
          </button>
        ) : (
          <textarea
            value={text}
            onChange={(e) => set(which === 'front' ? { title: e.target.value.slice(0, max) } : { subtitle: e.target.value.slice(0, max) })}
            placeholder={which === 'front' ? 'e.g. Guess the price?' : 'e.g. Only RM49 this week!'}
            aria-label={`${which === 'front' ? 'Front' : 'Back'} text`}
            rows={5}
            className={`${AREA} aspect-[4/3] resize-none`}
          />
        )}
      </fieldset>
    );
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-4 sm:flex-row">
        {side('front')}
        {side('back')}
      </div>
      <p className="px-1 text-xs text-faint">Visitors tap the card to turn it over.</p>
    </div>
  );
}

/** An ISO time as a datetime-local value in the visitor's own time zone ('' when unset). */
function localInput(iso?: string): string {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}T${two(t.getHours())}:${two(t.getMinutes())}`;
}

/** A sliding banner's slides: each a picture with its words and link, dragged into order by its grip. */
function SlidesFields({ edit, set, images, onSlidePhoto }: Pick<BlockEditorProps, 'edit' | 'set' | 'images' | 'onSlidePhoto'>) {
  const d = edit.data ?? {};
  const slides = d.slides ?? [];
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const change = (i: number, patch: Partial<BannerSlide>) => put({ slides: slides.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const drag = useRowDrag(slides.length, (from, to) => {
    const next = slides.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    put({ slides: next });
  });
  return (
    <>
      {slides.length ? (
        <ol className="space-y-3">
          {slides.map((sl, i) => {
            const pic = images[sl.media_id];
            return (
              <li key={i} ref={(el) => { drag.rows.current[i] = el; }} className={`relative flex gap-2 rounded-2xl bg-card p-2 ring-1 ring-line ${drag.dragging === i ? 'shadow-lg' : ''}`}>
                <button type="button" {...drag.grip(i)} aria-label={`Move slide ${i + 1}: drag, or use the arrow keys`} className="grid w-6 shrink-0 cursor-grab touch-none place-items-center rounded-full text-faint hover:text-ink">
                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => onSlidePhoto?.(i)} className="grid h-20 w-24 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface text-faint hover:text-ink" aria-label={`Change slide ${i + 1}’s picture`}>
                  {pic ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={pic} alt="" draggable={false} className="h-full w-full object-cover" />
                  ) : (
                    <ImagePlus className="h-5 w-5" aria-hidden="true" />
                  )}
                </button>
                <div className="min-w-0 flex-1 space-y-2">
                  <input value={sl.title ?? ''} onChange={(e) => change(i, { title: e.target.value.slice(0, 120) || undefined })} placeholder="Words (optional)" aria-label={`Slide ${i + 1} words`} className={FIELD} />
                  <input value={sl.url ?? ''} onChange={(e) => change(i, { url: e.target.value.slice(0, 2000) || undefined })} placeholder="Link (optional): https://" inputMode="url" aria-label={`Slide ${i + 1} link`} className={FIELD} />
                </div>
                <RemoveItem label={`Remove slide ${i + 1}`} onClick={() => put({ slides: slides.filter((_, j) => j !== i) })} />
              </li>
            );
          })}
        </ol>
      ) : null}
      {slides.length < BANNER_SLIDES_MAX ? (
        <button
          type="button"
          onClick={() => onSlidePhoto?.(slides.length)}
          className={slides.length ? 'btn btn-ghost btn-sm' : 'grid aspect-[2/1] w-full place-items-center rounded-2xl bg-surface text-faint hover:text-ink'}
        >
          {slides.length ? (
            <><Plus className="h-4 w-4" aria-hidden="true" />Add a slide</>
          ) : (
            <span className="flex flex-col items-center gap-1 text-xs font-semibold"><ImagePlus className="h-6 w-6" aria-hidden="true" />Pick the first picture (wide works best)</span>
          )}
        </button>
      ) : null}
      {slides.some((x) => x.url?.trim()) ? (
        <input
          id="lp-edit-cta"
          value={d.cta ?? ''}
          onChange={(e) => put({ cta: e.target.value.slice(0, BANNER_CTA_MAX) || undefined })}
          placeholder="Button words on slides with a link (optional)"
          aria-label="Button words"
          className={FIELD}
        />
      ) : null}
      <Checkbox checked={!!d.auto} onChange={(on) => put({ auto: on ? true : undefined })} label="Change slides automatically" />
      <Checkbox checked={d.pin === 'top'} onChange={(on) => put({ pin: on ? 'top' : undefined })} label="Pin above your name" />
      <p className="px-1 text-xs text-faint">Visitors swipe through up to {BANNER_SLIDES_MAX} pictures.</p>
    </>
  );
}

const BANNER_LOOK_LABEL: Record<BannerLook, string> = { text: 'Colour strip', image: 'Picture', slides: 'Slides' };

/** Banner: a coloured strip, a picture or slides, its words, an optional link and button, a countdown, sliding and pinning. */
function BannerFields({ edit, set, images, onPhoto, onSlidePhoto }: BlockEditorProps) {
  const d = edit.data ?? {};
  const look: BannerLook = d.look === 'image' || d.look === 'slides' ? d.look : 'text';
  const setLook = (k: BannerLook) => {
    // Turning a picture into slides keeps it as the first one.
    if (k === 'slides' && !d.slides?.length) {
      const first = look === 'image' && edit.media_id ? [{ media_id: edit.media_id, ...(edit.title ? { title: edit.title } : {}), ...(edit.url ? { url: edit.url } : {}) }] : [];
      put({ look: k, slides: first, auto: true });
    } else put({ look: k });
  };
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const pic = edit.media_id ? images[edit.media_id] : undefined;
  return (
    <div className="space-y-3">
      <span className="inline-flex rounded-full bg-surface p-0.5 text-xs font-semibold" role="radiogroup" aria-label="Banner look">
        {(['text', 'image', 'slides'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={look === k}
            onClick={() => setLook(k)}
            className={`rounded-full px-3 py-1 transition ${look === k ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}
          >
            {BANNER_LOOK_LABEL[k]}
          </button>
        ))}
      </span>
      {look === 'slides' ? <SlidesFields edit={edit} set={set} images={images} onSlidePhoto={onSlidePhoto} /> : (<>
      {look === 'image' ? (
        <button type="button" onClick={onPhoto} className="grid aspect-[2/1] w-full place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink" aria-label="Banner picture">
          {pic ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={pic} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-1 text-xs font-semibold"><ImagePlus className="h-6 w-6" aria-hidden="true" />Pick a picture (wide works best)</span>
          )}
        </button>
      ) : null}
      <input
        id="lp-edit-title"
        autoFocus
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder={look === 'image' ? 'Words over the picture (optional)' : 'e.g. Free shipping this week'}
        className={FIELD}
      />
      <input
        id="lp-edit-sub"
        value={edit.subtitle}
        onChange={(e) => set({ subtitle: e.target.value.slice(0, 300) })}
        placeholder="A second line (optional)"
        className={FIELD}
      />
      <div className="grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <input
          id="lp-edit-url"
          value={edit.url ?? ''}
          onChange={(e) => set({ url: e.target.value })}
          placeholder="Link (optional): https://"
          inputMode="url"
          className={FIELD}
        />
        <input
          id="lp-edit-cta"
          value={d.cta ?? ''}
          onChange={(e) => put({ cta: e.target.value.slice(0, BANNER_CTA_MAX) || undefined })}
          placeholder="Button words, e.g. Shop now"
          aria-label="Button words"
          className={FIELD}
        />
      </div>
      <label className="block">
        <span className="mb-1 block px-1 text-xs font-semibold text-soft">Countdown to (optional)</span>
        <span className="flex gap-2">
          <input
            id="lp-edit-ends"
            type="datetime-local"
            value={localInput(d.ends)}
            onChange={(e) => {
              const t = e.target.value ? new Date(e.target.value) : null;
              put({ ends: t && !Number.isNaN(t.getTime()) ? t.toISOString() : undefined });
            }}
            className={FIELD}
          />
          {d.ends ? (
            <button type="button" onClick={() => put({ ends: undefined })} className="btn btn-ghost btn-sm shrink-0">Clear</button>
          ) : null}
        </span>
      </label>
      {look === 'text' ? (
        // Sliding strips belong at the top, so turning it on pins it too; the pin can still be unticked.
        <Checkbox checked={!!d.slide} onChange={(on) => put(on ? { slide: true, pin: 'top' } : { slide: undefined })} label="Slide the words across" />
      ) : null}
      <Checkbox checked={d.pin === 'top'} onChange={(on) => put({ pin: on ? 'top' : undefined })} label="Pin above your name" />
      {d.cta && !edit.url ? <p className="px-1 text-xs text-faint">Add a link to show the button.</p> : null}
      </>)}
    </div>
  );
}

/** Photo: a picture from the device, a caption and an optional link. */
function ImageFields({ edit, set, images, onPhoto }: BlockEditorProps) {
  const pic = edit.media_id ? images[edit.media_id] : undefined;
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onPhoto}
        className="group relative grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink"
        aria-label={pic ? 'Change the photo' : 'Pick a photo'}
      >
        {pic ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={pic} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1.5 text-xs font-semibold">
            <ImagePlus className="h-6 w-6" aria-hidden="true" />
            Pick a photo from your device
          </span>
        )}
      </button>
      <input
        id="lp-edit-title"
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder="Caption (optional)"
        className={FIELD}
      />
      <input
        id="lp-edit-url"
        value={edit.url ?? ''}
        onChange={(e) => set({ url: e.target.value })}
        placeholder="Link (optional): https://"
        inputMode="url"
        className={FIELD}
      />
      <p className="text-xs text-muted">The photo shows at its own shape. Add a caption below it, or make the whole photo a link.</p>
    </div>
  );
}

/** Video: the creator's own clip, its shape, and whether it plays as a silent loop. */
function VideoFields({ edit, set, images, onPhoto }: BlockEditorProps) {
  const d = edit.data ?? {};
  const aspect = VIDEO_ASPECTS.find((a) => a.value === d.aspect) ?? VIDEO_ASPECTS[0];
  const id = edit.media_id;
  const still = id ? images[`poster:${id}`] ?? images[id] : undefined;
  const clip = id ? images[`clip:${id}`] : undefined;
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onPhoto}
        className="relative mx-auto grid max-h-72 w-full place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink"
        style={{ aspectRatio: aspect.css, maxWidth: aspect.value === '16:9' ? undefined : '12rem' }}
        aria-label={id ? 'Change the video' : 'Pick a video'}
      >
        {still && still !== clip ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={still} alt="" className="h-full w-full object-cover" />
        ) : clip ? (
          <video src={`${clip}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
        ) : (
          <span className="flex flex-col items-center gap-1 text-xs font-semibold"><Film className="h-6 w-6" aria-hidden="true" />Pick a video</span>
        )}
        {id ? <Film className="absolute bottom-2 right-2 h-4 w-4 text-white drop-shadow" aria-hidden="true" /> : null}
      </button>
      <div>
        <span id="lp-video-shape" className="mb-1 block px-1 text-xs font-semibold text-soft">Shape</span>
        <div role="radiogroup" aria-labelledby="lp-video-shape" className="grid grid-cols-4 gap-1.5">
          {VIDEO_ASPECTS.map((a) => (
            <button
              key={a.value}
              type="button"
              role="radio"
              aria-checked={aspect.value === a.value}
              onClick={() => put({ aspect: a.value })}
              className={`rounded-full px-2 py-2 text-xs font-semibold transition ${aspect.value === a.value ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}
            >
              {a.label}
              <span className="block text-[10px] font-normal opacity-70">{a.value}</span>
            </button>
          ))}
        </div>
      </div>
      <input
        id="lp-edit-title"
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder="Caption (optional)"
        className={FIELD}
      />
      <Checkbox
        checked={!!d.loop}
        onChange={(on) => put({ loop: on ? true : undefined })}
        label="Play by itself as a silent loop"
        hint="No controls, like a moving picture. Off: visitors press play, with sound."
      />
    </div>
  );
}

/** Collection: a heading, its layout (list, grid, carousel, showcase), the button's words, and its items. */
function CollectionFields({ edit, set, images, onItemPhoto }: BlockEditorProps) {
  const d = edit.data ?? {};
  const items = d.items ?? [];
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const putItems = (next: typeof items) => put({ items: next });
  const change = (i: number, patch: Partial<(typeof items)[number]>) => putItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, by: number) => {
    const j = i + by;
    if (j < 0 || j >= items.length) return;
    const next = items.slice();
    [next[i], next[j]] = [next[j], next[i]];
    putItems(next);
  };
  return (
    <div className="space-y-3">
      <input
        id="lp-edit-title"
        autoFocus
        value={edit.title}
        onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
        placeholder="Heading (optional), e.g. My favourites"
        className={FIELD}
      />
      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-faint">Layout</p>
        <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Collection layout">
          {SHOP_LAYOUTS.map((l) => {
            const on = (d.shop ?? 'grid') === l.value;
            return (
              <button
                key={l.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => put({ shop: l.value })}
                className={`flex flex-col items-center gap-1.5 rounded-2xl p-2 text-[11px] font-semibold transition ${on ? 'bg-accent-soft text-ink ring-2 ring-accent' : 'bg-surface text-soft hover:text-ink'}`}
              >
                <LayoutGlyph layout={l.value} />
                {l.label}
              </button>
            );
          })}
        </div>
      </div>
      <input
        id="lp-edit-buy"
        value={d.buy ?? ''}
        onChange={(e) => put({ buy: e.target.value.slice(0, SHOP_CTA_MAX) || undefined })}
        placeholder="Button words (optional): Buy, Watch, Read…"
        aria-label="Button words"
        className={FIELD}
      />
      <ol className="space-y-3">
        {items.map((it, i) => {
          const pic = it.media_id ? images[it.media_id] : undefined;
          return (
            <li key={i} className="flex gap-2 rounded-2xl bg-surface/60 p-2">
              <button
                type="button"
                onClick={() => onItemPhoto(i)}
                className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-surface text-faint hover:text-ink"
                aria-label={`Item ${i + 1} picture`}
              >
                {pic ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pic} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex flex-col items-center gap-1 text-[11px] font-semibold"><ImagePlus className="h-5 w-5" aria-hidden="true" />Picture</span>
                )}
              </button>
              <div className="min-w-0 flex-1 space-y-2">
                <input value={it.title} onChange={(e) => change(i, { title: e.target.value.slice(0, 120) })} placeholder="Title" aria-label={`Item ${i + 1} title`} className={FIELD} />
                <input value={it.url} onChange={(e) => change(i, { url: e.target.value.slice(0, 2000) })} placeholder="Link: your shop, a video, an article…" inputMode="url" aria-label={`Item ${i + 1} link`} className={FIELD} />
                <div className="flex gap-2">
                  <input value={it.price} onChange={(e) => change(i, { price: e.target.value.slice(0, 40) })} placeholder="Price (optional)" aria-label={`Item ${i + 1} price`} className={FIELD} />
                  <input value={it.was ?? ''} onChange={(e) => change(i, { was: e.target.value.slice(0, 40) || undefined })} placeholder="Was (optional)" aria-label={`Item ${i + 1} price before the sale`} className={FIELD} />
                </div>
                <Checkbox checked={!!it.sold} onChange={(on) => change(i, { sold: on ? true : undefined })} label="Sold out" />
              </div>
              <div className="flex shrink-0 flex-col">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move item ${i + 1} up`} className="grid h-9 w-9 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink disabled:opacity-30">↑</button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`Move item ${i + 1} down`} className="grid h-9 w-9 place-items-center rounded-full text-faint hover:bg-surface hover:text-ink disabled:opacity-30">↓</button>
                {items.length > 1 ? <RemoveItem label={`Remove item ${i + 1}`} onClick={() => putItems(items.filter((_, j) => j !== i))} /> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {items.length < BLOCK_ITEMS_MAX ? (
        <button type="button" onClick={() => putItems([...items, { title: '', price: '', url: '' }])} className="btn btn-ghost btn-sm">
          <Plus className="h-4 w-4" aria-hidden="true" />Add item
        </button>
      ) : null}
      <p className="px-1 text-xs text-faint">An item needs a title and a link to show. Add a price and it becomes a product with a buy button; sold-out ones stay on show without a link.</p>
    </div>
  );
}

/** A small drawing of each collection layout, for its picker. */
function LayoutGlyph({ layout }: { layout: string }) {
  const box = 'block rounded-[3px] bg-current opacity-60';
  return (
    <span className="flex h-9 w-full items-center justify-center" aria-hidden="true">
      {layout === 'list' ? (
        <span className="flex w-8 flex-col gap-1">{[0, 1, 2].map((i) => <span key={i} className={`${box} h-1.5 w-full rounded-full`} />)}</span>
      ) : layout === 'grid' ? (
        <span className="grid w-8 grid-cols-2 gap-1">{[0, 1, 2, 3].map((i) => <span key={i} className={`${box} h-3`} />)}</span>
      ) : layout === 'row' ? (
        <span className="flex w-9 gap-1 overflow-hidden"><span className={`${box} h-7 w-5 shrink-0`} /><span className={`${box} h-7 w-5 shrink-0`} /><span className={`${box} h-7 w-3 shrink-0`} /></span>
      ) : (
        <span className="grid w-8 grid-cols-2 gap-1"><span className={`${box} col-span-2 h-4`} /><span className={`${box} h-2.5`} /><span className={`${box} h-2.5`} /></span>
      )}
    </span>
  );
}

/**
 * Form: a heading, an intro and a cover picture, then the questions. Each
 * question has a type (text, email, choices, a file…), its words, whether
 * it must be answered, and options for the choice types.
 */
/**
 * Drag rows of a list by a grip; the others slide aside to open the slot
 * (lib/linkDrag, measured once at pick-up, as the page's links do). The
 * arrow keys on a focused grip move the row one place too.
 */
function useRowDrag(count: number, onMove: (from: number, to: number) => void) {
  const rows = useRef<(HTMLElement | null)[]>([]);
  const st = useRef<{ from: number; drop: number; y0: number; size: number; lines: DragLines } | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const reset = () => {
    for (const el of rows.current) {
      if (!el) continue;
      el.style.transition = '';
      el.style.transform = '';
      el.style.zIndex = '';
    }
  };
  const down = (e: PointerEvent<HTMLElement>, i: number) => {
    if (e.button !== 0 || count < 2) return;
    const els = rows.current.slice(0, count);
    if (els.some((el) => !el)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const boxes = els.map((el) => el!.getBoundingClientRect());
    const gap = Math.max(0, boxes[1].top - boxes[0].bottom);
    st.current = { from: i, drop: i, y0: e.clientY, size: boxes[i].height + gap, lines: { from: i, tops: boxes.map((b) => b.top), heights: boxes.map((b) => b.height) } };
    els.forEach((el, k) => {
      el!.style.transition = k === i ? 'none' : 'transform 150ms ease-out';
    });
    els[i]!.style.zIndex = '10';
    setDragging(i);
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const s = st.current;
    if (!s) return;
    const el = rows.current[s.from];
    if (el) el.style.transform = `translate3d(0, ${e.clientY - s.y0}px, 0)`;
    const k = dropIndex(e.clientY, s.lines);
    if (k === s.drop) return;
    s.drop = k;
    for (let i = 0; i < count; i++) {
      const r = rows.current[i];
      if (!r || i === s.from) continue;
      const y = rowShift(i, s.from, k, s.size);
      r.style.transform = y ? `translate3d(0, ${y}px, 0)` : '';
    }
  };
  const up = () => {
    const s = st.current;
    if (!s) return;
    st.current = null;
    // Transforms off and the new order in the same task: no frame in between.
    reset();
    setDragging(null);
    if (s.drop !== s.from) onMove(s.from, s.drop);
  };
  const key = (e: KeyboardEvent<HTMLElement>, i: number) => {
    const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -1;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (to >= 0 && to < count) onMove(i, to);
  };
  return {
    rows,
    dragging,
    grip: (i: number) => ({
      onPointerDown: (e: PointerEvent<HTMLElement>) => down(e, i),
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: up,
      onLostPointerCapture: up,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => key(e, i),
    }),
  };
}

/** A form question's picture or clip in the builder: a preview with Change and Remove, or a button to add one. */
function QuestionMedia({ media, images, onPick, onRemove, n }: { media?: FormField['media']; images: Record<string, string>; onPick?: () => void; onRemove: () => void; n: number }) {
  if (!media) {
    return onPick ? (
      <button type="button" onClick={onPick} className="btn btn-ghost btn-sm">
        <ImagePlus className="h-4 w-4" aria-hidden="true" />Add a picture or video
      </button>
    ) : null;
  }
  const clip = media.kind === 'video';
  const still = clip ? images[`poster:${media.id}`] : images[media.id];
  const playable = clip ? images[`clip:${media.id}`] : undefined;
  const what = clip ? 'video' : 'picture';
  return (
    <div className="flex items-center gap-3 rounded-xl bg-card p-2">
      <span className="relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-surface text-faint">
        {still ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={still} alt="" className="h-full w-full object-cover" />
        ) : playable ? (
          <video src={`${playable}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
        ) : (
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
        )}
        {clip ? <Film className="absolute bottom-1 right-1 h-3.5 w-3.5 text-white drop-shadow" aria-hidden="true" /> : null}
      </span>
      <span className="min-w-0 flex-1 text-xs text-muted">{clip ? 'Video' : 'Picture'} above the answer</span>
      {onPick ? <button type="button" onClick={onPick} className="btn btn-ghost btn-sm" aria-label={`Change question ${n} ${what}`}>Change</button> : null}
      <button type="button" onClick={onRemove} className="btn btn-ghost btn-sm" aria-label={`Remove question ${n} ${what}`}>Remove</button>
    </div>
  );
}

function FormFields({ edit, set, images, onPhoto, onQuestionMedia }: BlockEditorProps) {
  const d = edit.data ?? {};
  const fields = (d.fields ?? []) as FormField[];
  const [open, setOpen] = useState<string | null>(null);
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const putFields = (next: FormField[]) => put({ fields: next });
  const change = (i: number, patch: Partial<FormField>) => putFields(fields.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const drag = useRowDrag(fields.length, (from, to) => {
    const next = fields.slice();
    const [f] = next.splice(from, 1);
    next.splice(to, 0, f);
    putFields(next);
  });
  const retype = (i: number, type: FormFieldType) => {
    const f = fields[i];
    const opts = isChoice(type) ? (f.options?.length ? f.options : ['', '']) : undefined;
    const { options: _o, placeholder: _p, ...rest } = f;
    void _o;
    void _p;
    if (type === 'consent') return change(i, { type, label: f.label.trim() || FORM_CONSENT_LABEL, options: undefined, placeholder: undefined, required: undefined });
    change(i, { ...rest, type, ...(opts ? { options: opts } : {}), ...(!isChoice(type) && type !== 'file' && type !== 'date' && f.placeholder ? { placeholder: f.placeholder } : {}) });
  };
  const files = fields.filter((f) => f.type === 'file').length;
  const hasBox = fields.some((f) => f.type === 'consent');
  const pic = edit.media_id ? images[edit.media_id] : undefined;
  return (
    <div className="space-y-3">
      {/* The banner shows whole on the page, in its own shape, so it does here too. */}
      <button type="button" onClick={onPhoto} className={`grid w-full place-items-center overflow-hidden rounded-2xl bg-surface text-faint hover:text-ink ${pic ? '' : 'aspect-[3/1]'}`} aria-label={pic ? 'Change the banner picture' : 'Add a banner picture'}>
        {pic ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={pic} alt="" className="block h-auto w-full" />
        ) : (
          <span className="flex flex-col items-center gap-1 text-xs font-semibold"><ImagePlus className="h-5 w-5" aria-hidden="true" />Banner picture (optional)</span>
        )}
      </button>
      <p className="text-xs text-faint">Shown whole, in the picture’s own shape. Suggested: 1200 × 600 px (2:1) for a strip, or 1080 × 1080 px for a square. JPG or PNG.</p>
      {pic ? (
        <button type="button" onClick={() => set({ media_id: null, data: { ...edit.data, media_width: undefined, media_height: undefined } })} className="btn btn-ghost btn-sm">Remove banner</button>
      ) : null}
      <input id="lp-edit-title" autoFocus value={edit.title} onChange={(e) => set({ title: e.target.value.slice(0, 120) })} placeholder="Form title (optional), e.g. Work with me" className={FIELD} />
      <GrowArea id="lp-edit-sub" value={edit.subtitle} onChange={(e) => set({ subtitle: e.target.value.slice(0, 300) })} placeholder="A line about it (optional), e.g. Tell me about your brand and I’ll reply in 2 days." rows={2} className={AREA} />

      <p className="pt-1 text-xs font-bold uppercase tracking-wide text-faint">Questions <span className="font-semibold normal-case">({fields.length}/{FORM_FIELDS_MAX})</span></p>
      <ol className="space-y-2">
        {fields.map((f, i) => {
          const expanded = open === f.id || !f.label.trim();
          const typeLabel = FORM_FIELD_TYPES.find((t) => t.value === f.type)?.label ?? 'Short answer';
          return (
            <li
              key={f.id}
              ref={(el) => { drag.rows.current[i] = el; }}
              className={`relative rounded-2xl p-2 ${drag.dragging === i ? 'bg-card shadow-lg ring-2 ring-accent/40' : 'bg-surface/60'}`}
            >
              <div className="flex items-center gap-1.5">
                {fields.length > 1 ? (
                  <button
                    type="button"
                    {...drag.grip(i)}
                    aria-label={`Drag question ${i + 1} to reorder. Use the up and down arrow keys too.`}
                    title="Drag to reorder"
                    className={`grid h-9 w-6 shrink-0 touch-none place-items-center rounded-lg text-faint hover:bg-card hover:text-ink ${drag.dragging === i ? 'cursor-grabbing' : 'cursor-grab'}`}
                  >
                    <GripVertical className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : null}
                <span className="w-4 shrink-0 text-center text-xs font-bold text-faint">{i + 1}</span>
                <button type="button" onClick={() => setOpen(expanded && f.label.trim() ? null : f.id)} aria-expanded={expanded} className="min-w-0 flex-1 rounded-lg px-1 py-1.5 text-left">
                  <span className="block truncate text-sm font-semibold text-ink">{f.label || 'New question'}{f.required ? <span className="text-accent"> *</span> : null}</span>
                  <span className="block text-[11px] text-muted">{typeLabel}{isChoice(f.type) ? ` · ${(f.options ?? []).filter((o) => o.trim()).length} options` : ''}</span>
                </button>
                {fields.length > 1 ? <RemoveItem label={`Remove question ${i + 1}`} onClick={() => putFields(fields.filter((_, j) => j !== i))} /> : null}
              </div>
              {expanded ? (
                <div className="mt-2 space-y-2 pl-7">
                  <input
                    value={f.label}
                    onChange={(e) => change(i, { label: e.target.value.slice(0, FORM_LABEL_MAX) })}
                    placeholder="Question, e.g. What’s your budget?"
                    aria-label={`Question ${i + 1}`}
                    autoFocus={!f.label}
                    className={FIELD}
                  />
                  <GrowArea
                    value={f.help ?? ''}
                    onChange={(e) => change(i, { help: e.target.value.slice(0, FORM_HELP_MAX) || undefined })}
                    placeholder="Description (optional): more about the question"
                    aria-label={`Question ${i + 1} description`}
                    rows={1}
                    className={AREA}
                  />
                  <QuestionMedia
                    media={f.media}
                    images={images}
                    onPick={onQuestionMedia ? () => onQuestionMedia(i) : undefined}
                    onRemove={() => change(i, { media: undefined })}
                    n={i + 1}
                  />
                  <select
                    value={f.type}
                    onChange={(e) => retype(i, e.target.value as FormFieldType)}
                    aria-label={`Question ${i + 1} type`}
                    className={FIELD}
                  >
                    {FORM_FIELD_TYPES.map((t) => (
                      <option key={t.value} value={t.value} disabled={(t.value === 'file' && f.type !== 'file' && files >= FORM_FILE_FIELDS_MAX) || (t.value === 'consent' && f.type !== 'consent' && hasBox)}>
                        {t.label} · {t.hint}
                      </option>
                    ))}
                  </select>
                  {isChoice(f.type) ? (
                    <div className="space-y-1.5">
                      {(f.options ?? []).map((o, k) => (
                        <div key={k} className="flex items-center gap-2">
                          <span className={`h-4 w-4 shrink-0 border-2 border-faint ${f.type === 'multi' ? 'rounded' : 'rounded-full'}`} aria-hidden="true" />
                          <input
                            value={o}
                            onChange={(e) => change(i, { options: (f.options ?? []).map((x, m) => (m === k ? e.target.value.slice(0, FORM_OPTION_MAX) : x)) })}
                            placeholder={`Option ${k + 1}`}
                            aria-label={`Question ${i + 1} option ${k + 1}`}
                            className={FIELD}
                          />
                          {(f.options ?? []).length > 2 ? (
                            <RemoveItem label={`Remove option ${k + 1}`} onClick={() => change(i, { options: (f.options ?? []).filter((_, m) => m !== k) })} />
                          ) : null}
                        </div>
                      ))}
                      {(f.options ?? []).length < FORM_OPTIONS_MAX ? (
                        <button type="button" onClick={() => change(i, { options: [...(f.options ?? []), ''] })} className="btn btn-ghost btn-sm">
                          <Plus className="h-4 w-4" aria-hidden="true" />Add option
                        </button>
                      ) : null}
                    </div>
                  ) : f.type === 'consent' ? (
                    <p className="text-[11px] leading-relaxed text-muted">
                      People tick this themselves. It is never ticked at first and can’t be required.
                      {fields.some((x) => x.type === 'phone') ? '' : ' Add a Phone question too, so you know which number agreed.'}
                    </p>
                  ) : f.type !== 'file' && f.type !== 'date' ? (
                    <input
                      value={f.placeholder ?? ''}
                      onChange={(e) => change(i, { placeholder: e.target.value.slice(0, FORM_PLACEHOLDER_MAX) || undefined })}
                      placeholder="Hint inside the box (optional)"
                      aria-label={`Question ${i + 1} hint`}
                      className={FIELD}
                    />
                  ) : f.type === 'file' ? (
                    <p className="text-[11px] text-muted">Visitors can attach one photo, video or document, up to 10 MB. You download it from Responses.</p>
                  ) : null}
                  {f.type === 'consent' ? null : <Checkbox checked={!!f.required} onChange={(on) => change(i, { required: on ? true : undefined })} label="Required" />}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {fields.length < FORM_FIELDS_MAX ? (
        <div className="flex flex-wrap gap-1.5">
          {([['short', 'Text'], ['long', 'Paragraph'], ['single', 'Single choice'], ['multi', 'Multiple choice'], ['email', 'Email'], ['phone', 'Phone'], ['file', 'File'], ['consent', 'Promotions box']] as const).map(([type, label]) => (
            <button
              key={type}
              type="button"
              disabled={(type === 'file' && files >= FORM_FILE_FIELDS_MAX) || (type === 'consent' && hasBox)}
              onClick={() => {
                const f = newField(type);
                putFields([...fields, f]);
                setOpen(f.id);
              }}
              className="btn btn-ghost btn-sm disabled:opacity-40"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />{label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="grid gap-2 border-t border-line pt-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <label htmlFor="lp-edit-submit" className="block">
          <span className="mb-1 block px-1 text-xs font-semibold text-soft">Button text</span>
          <input id="lp-edit-submit" value={d.submit ?? ''} onChange={(e) => put({ submit: e.target.value.slice(0, FORM_SUBMIT_MAX) || undefined })} placeholder="Send" maxLength={FORM_SUBMIT_MAX} className={FIELD} />
        </label>
        <label htmlFor="lp-edit-thanks" className="block">
          <span className="mb-1 block px-1 text-xs font-semibold text-soft">Thank-you message</span>
          <input id="lp-edit-thanks" value={d.thanks ?? ''} onChange={(e) => put({ thanks: e.target.value.slice(0, FORM_THANKS_MAX) || undefined })} placeholder="Thanks! I’ll be in touch." className={FIELD} />
        </label>
      </div>
      <p className="-mt-1 px-1 text-[11px] text-muted">Give the button its own colour and shape in the Style tab.</p>
      <FormGateFields blockId={edit.id} data={d} put={put} />
      <p className="px-1 text-xs text-faint">Answers land in this block’s Responses tab once your page is published. On Ultimate, people who leave an email or phone number also show up in your CRM. More types (number, date, dropdown) are in each question’s type menu.</p>
    </div>
  );
}

const fromLocalInput = (v: string) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};
const whenText = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * A form's response limit and open/close times (p308), with where it stands:
 * "12 / 50 responses", "Closes Tue, Dec 24, 6:00 PM".
 */
function FormGateFields({ blockId, data, put }: { blockId: string; data: NonNullable<LinkBlock['data']>; put: (patch: Partial<NonNullable<LinkBlock['data']>>) => void }) {
  const saved = /^[0-9a-f-]{36}$/i.test(blockId);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!saved) return;
    let stale = false;
    fetch(`/api/link/form/responses?block=${encodeURIComponent(blockId)}&count=1`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ count?: number }>) : null))
      .then((b) => !stale && typeof b?.count === 'number' && setCount(b.count))
      .catch(() => null);
    return () => {
      stale = true;
    };
  }, [blockId, saved]);
  const gate = cleanFormGate(data);
  const status = formStatus(gate, count);
  const problem = gateProblem(data);
  const [on, setOn] = useState(!!(gate.limit || gate.opens || gate.closes));
  const state =
    status.state === 'soon' ? `Opens ${whenText(status.opens)}` :
    status.state === 'closed' ? `Closed ${whenText(status.closes)}` :
    status.state === 'full' ? 'Full: no longer accepting responses' :
    status.closes ? `Open · closes ${whenText(status.closes)}` : 'Open';
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-xs font-semibold text-soft">Response limit and timing</span>
        <span className="text-xs text-muted">
          {count !== null ? `${responsesCount(count, gate.limit)} · ` : null}
          {state}
        </span>
      </div>
      {!on ? (
        <button type="button" onClick={() => setOn(true)} className="btn btn-ghost btn-sm">
          <Plus className="h-4 w-4" aria-hidden="true" />Limit responses or set a time
        </button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-3">
            <label htmlFor="lp-edit-limit" className="block">
              <span className="mb-1 block px-1 text-xs font-semibold text-soft">Max responses</span>
              <input
                id="lp-edit-limit"
                type="number"
                inputMode="numeric"
                min={1}
                max={FORM_LIMIT_MAX}
                step={1}
                value={data.limit ?? ''}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  put({ limit: e.target.value && Number.isFinite(n) && n > 0 ? Math.min(FORM_LIMIT_MAX, n) : undefined });
                }}
                placeholder="No limit"
                className={FIELD}
              />
            </label>
            <label htmlFor="lp-edit-opens" className="block">
              <span className="mb-1 block px-1 text-xs font-semibold text-soft">Opens</span>
              <input id="lp-edit-opens" type="datetime-local" value={localInput(data.opens)} onChange={(e) => put({ opens: fromLocalInput(e.target.value) })} className={FIELD} />
            </label>
            <label htmlFor="lp-edit-closes" className="block">
              <span className="mb-1 block px-1 text-xs font-semibold text-soft">Closes</span>
              <input id="lp-edit-closes" type="datetime-local" value={localInput(data.closes)} onChange={(e) => put({ closes: fromLocalInput(e.target.value) })} className={FIELD} />
            </label>
          </div>
          {problem ? <p className="px-1 text-xs font-semibold text-red-600">{problem}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <p className="text-[11px] text-muted">Leave a box empty for no limit or no time. When the form is full or outside its times, visitors see that it’s no longer accepting responses.</p>
            {gate.limit || gate.opens || gate.closes ? (
              <button type="button" onClick={() => put({ limit: undefined, opens: undefined, closes: undefined })} className="btn btn-ghost btn-sm">
                Clear all
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

/** Map: a place on Google Maps, how close it starts, satellite or map, and its shape. */
function MapFields({ edit, set }: BlockEditorProps) {
  const d = edit.data ?? {};
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const place = placeFromInput(d.place ?? '');
  const zoom = d.zoom ?? 15;
  const shape = MAP_ASPECTS.find((a) => a.value === d.shape) ?? MAP_ASPECTS[0];
  const short = isShortMapsLink(d.place);
  // A short share link (maps.app.goo.gl) is looked up by the server and swapped for the place it names.
  const [lookup, setLookup] = useState<{ link: string; state: 'reading' | 'failed' } | null>(null);
  const live = useRef(edit);
  live.current = edit;
  useEffect(() => {
    const link = (d.place ?? '').trim();
    if (!isShortMapsLink(link)) return setLookup(null);
    setLookup({ link, state: 'reading' });
    let stale = false;
    fetch(`/api/link/resolve?url=${encodeURIComponent(link)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ place?: string | null }>) : null))
      .then((body) => {
        if (stale) return;
        const now = live.current;
        if ((now.data?.place ?? '').trim() !== link) return;
        if (body?.place) {
          setLookup(null);
          set({ data: { ...now.data, place: body.place.slice(0, MAP_PLACE_MAX) } });
        } else setLookup({ link, state: 'failed' });
      })
      .catch(() => { if (!stale) setLookup({ link, state: 'failed' }); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.place]);
  return (
    <div className="space-y-3">
      <input
        id="lp-edit-place"
        autoFocus
        value={d.place ?? ''}
        onChange={(e) => put({ place: e.target.value.slice(0, 2000) })}
        placeholder="Address or place, e.g. Pavilion Kuala Lumpur"
        aria-label="Address or place"
        className={FIELD}
      />
      {short && lookup?.state === 'failed' ? (
        <p className="text-xs font-semibold text-red-700">Couldn’t read that short link. Type the address, or paste the long link from your browser’s address bar.</p>
      ) : short ? (
        <p className="px-1 text-[11px] font-semibold text-muted">Reading the link…</p>
      ) : (
        <p className="px-1 text-[11px] text-muted">An address, a business name, coordinates (3.149,101.713) or a Google Maps link.</p>
      )}
      {place && !short ? (
        <iframe
          key={`${place}:${zoom}:${d.sat ? 1 : 0}`}
          src={mapEmbedSrc(place.slice(0, MAP_PLACE_MAX), zoom, !!d.sat)}
          title="Map preview"
          loading="lazy"
          className="block w-full rounded-2xl border-0 bg-surface"
          style={{ aspectRatio: shape.css }}
        />
      ) : (
        <div className="grid w-full place-items-center rounded-2xl bg-surface text-faint" style={{ aspectRatio: shape.css }}>
          <span className="flex flex-col items-center gap-1 text-xs font-semibold"><MapPin className="h-6 w-6" aria-hidden="true" />Your map shows here</span>
        </div>
      )}
      <label className="block">
        <span className="mb-1 flex justify-between px-1 text-xs font-semibold text-soft"><span>Zoom</span><span className="tabular-nums">{zoom <= 10 ? 'City' : zoom <= 14 ? 'Area' : zoom <= 17 ? 'Street' : 'Building'}</span></span>
        <input type="range" min={3} max={20} value={zoom} onChange={(e) => put({ zoom: Number(e.target.value) })} className="w-full accent-accent" aria-label="Zoom" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <div role="radiogroup" aria-label="Map view" className="grid grid-cols-2 gap-1 rounded-full bg-surface p-1">
          {([[false, 'Map'], [true, 'Satellite']] as const).map(([sat, label]) => (
            <button key={label} type="button" role="radio" aria-checked={!!d.sat === sat} onClick={() => put({ sat: sat ? true : undefined })} className={`h-8 rounded-full text-xs font-semibold transition ${!!d.sat === sat ? 'bg-ink text-card shadow-sm' : 'text-soft hover:text-ink'}`}>
              {label}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label="Map shape" className="grid grid-cols-3 gap-1 rounded-full bg-surface p-1">
          {MAP_ASPECTS.map((a) => (
            <button key={a.value} type="button" role="radio" aria-checked={shape.value === a.value} onClick={() => put({ shape: a.value })} className={`h-8 rounded-full text-xs font-semibold transition ${shape.value === a.value ? 'bg-ink text-card shadow-sm' : 'text-soft hover:text-ink'}`}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A small drawing of each countdown look, for its picker. */
function CountdownGlyph({ timer }: { timer: CountdownStyle }) {
  const n = (k: number) => <span key={k} className="text-[9px] font-extrabold leading-none">0{k}</span>;
  if (timer === 'pill') return <span className="flex h-6 w-14 items-center justify-end gap-0.5 rounded-full bg-current/15 px-1.5">{n(1)}:{n(2)}</span>;
  if (timer === 'minimal') return <span className="flex items-center gap-0.5 text-base font-extrabold leading-none">02<span className="opacity-40">:</span>14</span>;
  return (
    <span className="flex gap-1">
      {[1, 2, 3].map((k) => (
        <span
          key={k}
          className={`grid h-6 w-5 place-items-center ${timer === 'ring' ? 'rounded-full border-2 border-current' : timer === 'flip' ? 'rounded-[3px] bg-current [&>span]:text-card' : timer === 'bold' ? 'rounded-[3px] bg-accent text-ink' : 'rounded-[4px] bg-current/15'}`}
        >
          {n(k)}
        </span>
      ))}
    </span>
  );
}

/**
 * Where a countdown shows: a small drawing of the page with a drop spot at
 * the top, in the top banners, under the header, in the links and at the
 * bottom. Drag the countdown chip into one, tap a spot, or use the arrow keys.
 */
function CountdownSpotPicker({ spot, onChange }: { spot: PageSpot; onChange: (spot: PageSpot) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; dx: number; dy: number; over: PageSpot; rects: { spot: PageSpot; top: number; bottom: number }[] } | null>(null);
  const done = useRef(false);
  const spotAt = (y: number, rects: { spot: PageSpot; top: number; bottom: number }[]): PageSpot => {
    // The spot under the pointer, else the nearest one (above the first or below the last, or between two).
    let best = rects[0]?.spot ?? spot;
    let dist = Infinity;
    for (const r of rects) {
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < dist) {
        dist = d;
        best = r.spot;
      }
    }
    return best;
  };
  const onDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rects = Array.from(boxRef.current?.querySelectorAll<HTMLElement>('[data-spot]') ?? []).map((el) => {
      const r = el.getBoundingClientRect();
      return { spot: el.dataset.spot as PageSpot, top: r.top, bottom: r.bottom };
    });
    if (!rects.length) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    done.current = false;
    setDrag({ x: e.clientX, y: e.clientY, dx: 0, dy: 0, over: spot, rects });
  };
  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const over = spotAt(e.clientY, drag.rects);
    setDrag({ ...drag, dx: e.clientX - drag.x, dy: e.clientY - drag.y, over });
  };
  const onUp = () => {
    if (!drag || done.current) return;
    done.current = true;
    const to = drag.over;
    setDrag(null);
    if (to !== spot) onChange(to);
  };
  const order = COUNTDOWN_SPOTS.map((x) => x.value);
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const i = order.indexOf(spot) + (e.key === 'ArrowUp' ? -1 : 1);
    if (i < 0 || i >= order.length) return;
    onChange(order[i]);
    requestAnimationFrame(() => boxRef.current?.querySelector<HTMLElement>('[data-spot-chip]')?.focus());
  };
  const target = drag?.over ?? spot;
  const bar = (w: string) => <span className={`block h-1.5 rounded-full bg-current/15 ${w}`} />;
  const slot = (value: PageSpot, extra?: ReactNode) => {
    const info = COUNTDOWN_SPOTS.find((x) => x.value === value)!;
    const here = spot === value;
    const hot = !!drag && target === value;
    return (
      <div
        key={value}
        data-spot={value}
        className={`relative rounded-xl border-2 border-dashed px-2 py-1.5 transition-colors ${hot ? 'border-accent bg-accent-soft' : here ? 'border-line bg-card' : 'border-line/70'}`}
      >
        {extra}
        {here ? (
          <button
            type="button"
            data-spot-chip=""
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onLostPointerCapture={onUp}
            onKeyDown={onKey}
            aria-label={`Countdown: ${info.label}. Drag it to another spot, or use the up and down arrow keys.`}
            title="Drag to move"
            style={drag ? { transform: `translate3d(${drag.dx}px, ${drag.dy}px, 0)` } : undefined}
            className={`relative z-10 flex w-full touch-none items-center gap-2 rounded-lg bg-ink px-2.5 py-1.5 text-left text-xs font-bold text-paper ${drag ? 'cursor-grabbing shadow-lg' : 'cursor-grab'}`}
          >
            <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
            <Timer className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">Countdown</span>
            <span className="shrink-0 font-semibold opacity-70">{info.label}</span>
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onChange(value)}
            className={`block w-full rounded-lg px-1 py-1 text-left text-[11px] font-semibold ${hot ? 'text-ink' : 'text-faint hover:text-ink'}`}
          >
            {hot ? `Drop here: ${info.label}` : info.label}
          </button>
        )}
      </div>
    );
  };
  return (
    <div>
      <p className="mb-2 text-xs font-bold uppercase tracking-wide text-faint">Where it shows</p>
      <div ref={boxRef} role="group" aria-label="Where the countdown shows" className="mx-auto max-w-xs space-y-1.5 rounded-[22px] bg-surface p-2.5 text-ink">
        {slot('top')}
        {slot('banner', <span className="mb-1.5 flex h-3 items-center rounded-md bg-current/10 px-1.5" aria-hidden="true">{bar('w-10')}</span>)}
        <div className="flex flex-col items-center gap-1 py-1.5" aria-hidden="true">
          <span className="h-7 w-7 rounded-full bg-current/15" />
          {bar('w-16')}
          <span className="block h-1 w-24 rounded-full bg-current/10" />
          <span className="mt-0.5 text-[10px] font-semibold text-faint">Your name and bio</span>
        </div>
        {slot('below')}
        {slot('links', <span className="mb-1.5 flex flex-col gap-1" aria-hidden="true"><span className="block h-3 rounded-md bg-current/10" /><span className="block h-3 rounded-md bg-current/10" /></span>)}
        {slot('bottom')}
      </div>
      <p className="mt-1.5 px-1 text-[11px] text-muted">{COUNTDOWN_SPOTS.find((x) => x.value === target)?.hint}. Drag the countdown to move it.</p>
    </div>
  );
}

/** Countdown: when it ends, its look, its words, what happens after, and an optional button. */
function CountdownFields({ edit, set }: BlockEditorProps) {
  const d = edit.data ?? {};
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const timer = COUNTDOWN_STYLES.find((x) => x.value === d.timer)?.value ?? 'cards';
  const at = (ms: number) => put({ ends: new Date(Math.ceil((Date.now() + ms) / 36e5) * 36e5).toISOString() });
  const past = d.ends ? Date.parse(d.ends) <= Date.now() : false;
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="mb-1 block px-1 text-xs font-semibold text-soft">Ends at (your time)</span>
        <input
          id="lp-edit-ends"
          type="datetime-local"
          value={localInput(d.ends)}
          onChange={(e) => {
            const t = e.target.value ? new Date(e.target.value) : null;
            put({ ends: t && !Number.isNaN(t.getTime()) ? t.toISOString() : undefined });
          }}
          className={FIELD}
        />
      </label>
      <div className="flex flex-wrap gap-1.5">
        {([['1 hour', 36e5], ['Tomorrow', 864e5], ['3 days', 3 * 864e5], ['1 week', 7 * 864e5], ['1 month', 30 * 864e5]] as const).map(([label, ms]) => (
          <button key={label} type="button" onClick={() => at(ms)} className="btn btn-ghost btn-sm">{label}</button>
        ))}
      </div>
      {past ? <p className="px-1 text-xs font-semibold text-red-700">That time has passed, so visitors see your “when it ends” message.</p> : null}
      <CountdownSpotPicker spot={blockSpot(edit)} onChange={(spot) => put({ spot: spot === 'links' ? undefined : spot })} />
      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-faint">Style</p>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Countdown style">
          {COUNTDOWN_STYLES.map((x) => {
            const on = timer === x.value;
            return (
              <button
                key={x.value}
                type="button"
                role="radio"
                aria-checked={on}
                title={x.hint}
                onClick={() => put({ timer: x.value })}
                className={`flex flex-col items-center gap-1.5 rounded-2xl px-1 py-2.5 text-[11px] font-semibold transition ${on ? 'bg-accent-soft text-ink ring-2 ring-accent' : 'bg-surface text-soft hover:text-ink'}`}
              >
                <span className="flex h-7 items-center"><CountdownGlyph timer={x.value} /></span>
                {x.label}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-muted">Every style uses your page’s colours, cards and font.</p>
      </div>
      <input id="lp-edit-title" value={edit.title} onChange={(e) => set({ title: e.target.value.slice(0, 120) })} placeholder="Title (optional), e.g. New collection drops in" className={FIELD} />
      <input id="lp-edit-sub" value={edit.subtitle} onChange={(e) => set({ subtitle: e.target.value.slice(0, 300) })} placeholder="A line about it (optional)" className={FIELD} />
      <input id="lp-edit-done" value={d.done ?? ''} onChange={(e) => put({ done: e.target.value.slice(0, COUNTDOWN_DONE_MAX) || undefined })} placeholder="When it ends, show: It’s live! Shop now" aria-label="Message when it ends" className={FIELD} />
      <Checkbox checked={d.after === 'hide'} onChange={(on) => put({ after: on ? 'hide' : undefined })} label="Hide it when it ends" hint="Instead of showing the message." />
      <div className="grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <input id="lp-edit-url" value={edit.url ?? ''} onChange={(e) => set({ url: e.target.value })} placeholder="Button link (optional): https://" inputMode="url" className={FIELD} />
        <input id="lp-edit-cta" value={d.cta ?? ''} onChange={(e) => put({ cta: e.target.value.slice(0, BANNER_CTA_MAX) || undefined })} placeholder="Button words: Remind me" aria-label="Button words" className={FIELD} />
      </div>
    </div>
  );
}

export const BLOCK_EDITORS: Record<LinkBlockKind, (p: BlockEditorProps) => ReactNode> = {
  link: BasicFields,
  product: BasicFields,
  embed: BasicFields,
  social: BasicFields,
  header: BasicFields,
  faq: FaqFields,
  dropdown: DropdownFields,
  flip: FlipFields,
  banner: BannerFields,
  video: VideoFields,
  image: ImageFields,
  collection: CollectionFields,
  form: FormFields,
  map: MapFields,
  countdown: CountdownFields,
};
