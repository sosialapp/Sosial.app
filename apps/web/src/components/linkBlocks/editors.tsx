'use client';

import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Film, FlipHorizontal, HelpCircle, ImagePlus, LayoutGrid, Link2, Megaphone, Music, Plus, ShoppingBag, Trash2, Type, Users } from '@/components/icons';
import { BANNER_CTA_MAX, BANNER_TAGS, BLOCK_ITEMS_MAX, SHOP_CTA_MAX, SHOP_LAYOUTS, VIDEO_ASPECTS, FAQ_A_MAX, FAQ_Q_MAX, type BannerTag, type FlipSide, type LinkBlockKind } from '@/lib/linkBlocks';
import { embedFor, isShortSoundcloud, type LinkBlock } from '@/lib/linkPage';
import { Checkbox } from '@/components/linkEditor/controls';
import { formatBytes, fromMinor, MAX_SELL_FILES, minAmount, formatPrice, SELL_CURRENCIES, sellProblem, toMinor, type ProductSell, type SellCurrency, type SellFile } from '@/lib/linkSelling';
import { uploadSellFile } from '@/lib/linkFileUpload';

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
  /** Enter in a one-line field saves. */
  onSave: () => void;
}

/** The icon each kind shows in the editor's list. */
export const BLOCK_ICONS: Record<LinkBlockKind, typeof Link2> = {
  link: Link2, product: ShoppingBag, embed: Music, social: Users, header: Type, faq: HelpCircle, dropdown: ChevronDown, flip: FlipHorizontal, banner: Megaphone, video: Film, collection: LayoutGrid, image: ImagePlus,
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
                  <p className="text-xs font-semibold text-ink">Logo colour</p>
                  <div role="radiogroup" aria-label="Logo colour" className="grid grid-cols-4 gap-1.5 rounded-xl bg-surface p-1">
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
                          className={`h-8 rounded-lg text-xs font-semibold transition ${on ? 'bg-ink text-card shadow-sm' : 'text-soft hover:bg-card hover:text-ink'}`}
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
const AREA = 'w-full resize-y rounded-xl bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/40';

/** A list row's remove button (FAQ questions, dropdown links). */
function RemoveItem({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-faint hover:bg-surface hover:text-ink">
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
              <textarea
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

/** Banner: a coloured strip or a picture, its words, an optional link and button, a countdown, a label and pinning. */
function BannerFields({ edit, set, images, onPhoto }: BlockEditorProps) {
  const d = edit.data ?? {};
  const look = d.look === 'image' ? 'image' : 'text';
  const put = (patch: Partial<NonNullable<LinkBlock['data']>>) => set({ data: { ...d, ...patch } });
  const pic = edit.media_id ? images[edit.media_id] : undefined;
  return (
    <div className="space-y-3">
      <span className="inline-flex rounded-full bg-surface p-0.5 text-xs font-semibold" role="radiogroup" aria-label="Banner look">
        {(['text', 'image'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={look === k}
            onClick={() => put({ look: k })}
            className={`rounded-full px-3 py-1 transition ${look === k ? 'bg-card text-ink shadow-sm' : 'text-soft hover:text-ink'}`}
          >
            {k === 'image' ? 'Picture' : 'Colour strip'}
          </button>
        ))}
      </span>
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
      <label className="block">
        <span className="mb-1 block px-1 text-xs font-semibold text-soft">Paid for? Say so</span>
        <select id="lp-edit-tag" value={d.tag ?? ''} onChange={(e) => put({ tag: (e.target.value || undefined) as BannerTag | undefined })} className={FIELD}>
          <option value="">No label</option>
          {BANNER_TAGS.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
      </label>
      <Checkbox checked={d.pin === 'top'} onChange={(on) => put({ pin: on ? 'top' : undefined })} label="Pin above your name" />
      <p className="px-1 text-xs text-faint">
        {d.cta && !edit.url ? 'Add a link to show the button. ' : ''}Label paid posts so visitors know.
      </p>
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
              className={`rounded-xl px-2 py-2 text-xs font-semibold transition ${aspect.value === a.value ? 'bg-ink text-card' : 'bg-surface text-soft hover:text-ink'}`}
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
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move item ${i + 1} up`} className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface hover:text-ink disabled:opacity-30">↑</button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === items.length - 1} aria-label={`Move item ${i + 1} down`} className="grid h-9 w-9 place-items-center rounded-lg text-faint hover:bg-surface hover:text-ink disabled:opacity-30">↓</button>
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
};
