import type { CSSProperties, ReactNode } from 'react';
import Image from 'next/image';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import LinkFlipCard from '@/components/LinkFlipCard';
import LinkCountdown from '@/components/LinkCountdown';
import LinkForm, { type QuestionMediaSrc } from '@/components/LinkForm';
import LinkCountdownBlock from '@/components/LinkCountdownBlock';
import { LazyCoverVideo as LinkCoverVideo } from '@/components/LinkLazy';
import LinkSlides from '@/components/LinkSlides';
import { BlockIconMark } from '@/components/linkBlocks/icons';
import { ICON_EM, resolveIcon, type BrandTone, type ResolvedIcon } from '@/lib/linkBlockStyle';
import { BANNER_SLIDE_MS, bannerSlides, MAP_ASPECTS, mapEmbedSrc, mapPlaceUrl, salePct, slideRepeats, VIDEO_ASPECTS, type LinkBlockKind } from '@/lib/linkBlocks';
import { embedFor, socialOf, type LinkBlock } from '@/lib/linkPage';
import { cleanFormGate, formButtonLook } from '@/lib/linkForms';

/**
 * How each kind of link page block renders (the block registry's view part;
 * definitions in lib/linkBlocks, settings forms in ./editors). No hooks and
 * no data fetching, so the public page renders them on the server; a kind
 * that needs the browser (the flip card) uses a client component inside.
 * The look comes from the page's CSS variables (lp-btn, lp-cardâ€¦).
 */

export const BRANDS = new Set<string>(['instagram', 'tiktok', 'x', 'facebook', 'threads', 'youtube', 'linkedin', 'bluesky', 'mastodon', 'pinterest', 'telegram', 'whatsapp', 'email', 'discord', 'reddit',
  'vk', 'vimeo', 'twitch', 'snapchat', 'spotify', 'soundcloud', 'applemusic', 'kick', 'medium', 'substack',
  'weibo', 'naver', 'kakaotalk', 'line', 'wechat', 'kuaishou', 'rednote', 'bilibili', 'qq', 'appstore', 'googleplay']);

/** What every block view gets from the page. */
export interface BlockContext {
  /** Signed image URLs by media id. */
  images: Record<string, string>;
  /** Where a button goes; `item` is a link's index inside a dropdown. */
  hrefFor: (b: LinkBlock, item?: number) => string;
  /** Set on buttons when the page has a minimum button height. */
  tall: Record<string, string>;
  /** The page's text colour (icons). */
  text: string;
  /** Intrinsic image sizes for photo blocks (so they reserve their space). */
  dims: Record<string, { width: number; height: number }>;
  /**
   * A block's own look and alignment as attributes for its button or panel
   * (CSS variables and data-align); empty when it has none, so an unstyled
   * block's markup is exactly what it always was.
   */
  attrs: (b: LinkBlock) => { style?: CSSProperties; 'data-align'?: string };
  /** The live page's handle, where form answers are sent; null in the editor's preview (the form doesn't send). */
  formHandle?: string | null;
  /** The editor's canvas: a tap selects the block, so nothing opens elsewhere. */
  editing?: boolean;
}

export interface BlockViewProps {
  block: LinkBlock;
  ctx: BlockContext;
}

/** Open/closed arrow for FAQ and dropdown rows (turns when the row opens). */
export function Chevron() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 transition-transform duration-200 group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/**
 * A button's words with its icon: icon, words and an empty column the
 * icon's width on the other side, so the words keep their alignment.
 */
function WithIcon({ icon, images, tone, radius, children }: { icon: ResolvedIcon; images: Record<string, string>; tone?: BrandTone; radius?: number; children: ReactNode }) {
  const mark = <BlockIconMark icon={icon} images={images} tone={tone} radius={radius} />;
  const gap = <span className="lp-icon-gap" aria-hidden="true" />;
  return (
    <span className="lp-btn-row" data-icon={icon.size} style={{ '--lp-icon-w': `${ICON_EM[icon.size]}em` } as CSSProperties}>
      {icon.side === 'left' ? mark : gap}
      <span className="lp-btn-words">{children}</span>
      {icon.side === 'right' ? mark : gap}
    </span>
  );
}

/** A plain button (also what a player falls back to). */
function LinkView({ block: b, ctx }: BlockViewProps) {
  const icon = resolveIcon(b.style, b.url);
  const words = (
    <>
      {b.title || b.url}
      {b.subtitle ? <span className="mt-0.5 block text-[0.75em]/[calc(1/0.75)] font-normal opacity-70">{b.subtitle}</span> : null}
    </>
  );
  return (
    <a href={ctx.hrefFor(b)} target="_blank" rel="noopener noreferrer" className="lp-btn lp-lift block w-full px-5 py-4 font-semibold" {...ctx.tall} {...ctx.attrs(b)}>
      {icon ? <WithIcon icon={icon} images={ctx.images} tone={b.style?.brand} radius={b.style?.iconRadius}>{words}</WithIcon> : words}
    </a>
  );
}

/**
 * What the product sheet (LinkProductSheet) shows when a product is tapped:
 * read from the tapped element, so the page stays plain links without it.
 */
export function productAttr(p: { title: string; desc?: string | null; price?: string | null; was?: string | null; img?: string; buy?: string; sold?: boolean; checkout?: boolean }): { 'data-lp-product': string } {
  return {
    'data-lp-product': JSON.stringify({
      t: p.title,
      ...(p.desc ? { d: p.desc } : {}),
      ...(p.price ? { p: p.price } : {}),
      ...(p.was ? { w: p.was } : {}),
      ...(p.img ? { i: p.img } : {}),
      ...(p.buy ? { b: p.buy } : {}),
      ...(p.sold ? { s: 1 } : {}),
      ...(p.checkout ? { k: 1 } : {}),
    }),
  };
}

function ProductView({ block: b, ctx }: BlockViewProps) {
  const img = b.media_id ? ctx.images[b.media_id] : undefined;
  // Sold on the page (p200): checkout opens in this tab and comes back here.
  const checkout = !!b.data?.sell;
  return (
    // A shop card: the photo across the top, then the name, a line about it,
    // and the price beside a Buy button that always stands out (--lp-buy-*).
    <a
      href={b.url || checkout ? ctx.hrefFor(b) : undefined}
      {...(checkout ? { rel: 'nofollow' } : { target: '_blank', rel: 'noopener noreferrer' })}
      className="lp-card lp-lift lp-product w-full text-left"
      {...productAttr({ title: b.title, desc: b.subtitle, price: b.price, img, checkout })}
    >
      {img ? (
        <span className="lp-product-pic">
          <Image src={img} alt="" fill sizes="(max-width: 640px) 100vw, 560px" />
        </span>
      ) : null}
      <span className="lp-product-body">
        <span className="lp-product-title">{b.title}</span>
        {b.subtitle ? <span className="lp-product-desc">{b.subtitle}</span> : null}
        <span className="lp-product-foot">
          {b.price ? <span className="lp-product-price">{b.price}</span> : <span aria-hidden="true" />}
          <span className="lp-buy">{checkout ? 'Buy now' : 'Buy'}</span>
        </span>
      </span>
    </a>
  );
}

/** A Spotify / YouTube / â€¦ player, or a plain button when the link can't play inline. */
function EmbedView(p: BlockViewProps) {
  const e = embedFor(p.block.url);
  if (!e) return <LinkView {...p} />;
  // Tall players (TikTok, Instagram) get a shape of their own and stay phone-width on wide pages.
  return (
    <div className={e.aspect ? 'lp-tall-embed w-full overflow-hidden' : 'w-full overflow-hidden'} style={{ borderRadius: 'var(--lp-card-r)' }}>
      <iframe
        src={e.src}
        title={p.block.title || e.provider}
        loading="lazy"
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
        className={`block w-full border-0 ${e.height || e.aspect ? '' : 'aspect-video'}`}
        style={e.height ? { height: e.height } : e.aspect ? { aspectRatio: e.aspect } : undefined}
      />
    </div>
  );
}

/** An icon in the row under the bio. */
function SocialView({ block: s, ctx }: BlockViewProps) {
  const email = s.data?.email?.trim();
  const custom = s.data?.icon === 'custom' && s.data?.icon_media_id ? ctx.images[s.data.icon_media_id] : undefined;
  const chosen = typeof s.data?.icon === 'string' && BRANDS.has(s.data.icon) ? s.data.icon : null;
  const kind = email ? 'email' : chosen ?? socialOf(s.url);
  const tone = s.style?.brand;
  const ink = tone === 'black' ? '#000000' : tone === 'white' ? '#FFFFFF' : ctx.text;
  return (
    <a
      href={email ? `mailto:${email}` : ctx.hrefFor(s)}
      target={email ? undefined : '_blank'}
      rel="noopener noreferrer"
      aria-label={s.title || kind || 'Link'}
      className="grid h-9 w-9 place-items-center rounded-full transition hover:scale-110"
      style={{ color: ink }}
    >
      {custom ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={custom} alt="" className="h-5 w-5 rounded-md object-cover" />
      ) : kind && BRANDS.has(kind) ? (
        tone === 'brand' ? (
          <BrandIcon provider={kind as BrandProvider} badge={false} className="h-5 w-5" />
        ) : (
          <BrandIcon provider={kind as BrandProvider} mono className="h-5 w-5" />
        )
      ) : (
        <span className="text-[0.875em]/[calc(1.25/0.875)] font-bold">{(s.title || kind || '•').charAt(0).toUpperCase()}</span>
      )}
    </a>
  );
}

function HeaderView({ block: b }: BlockViewProps) {
  return <h2 className="lp-align lp-muted pt-3 text-[0.875em]/[calc(1.25/0.875)] font-bold uppercase tracking-wide">{b.title}</h2>;
}

/**
 * An FAQ: questions that open to their answers. style.align lines up the
 * words (left when unset); centred questions get a spacer opposite the
 * chevron so they sit in the middle of the card.
 */
function FaqView({ block: b, ctx }: BlockViewProps) {
  const items = b.data?.faq ?? [];
  if (!items.length) return null;
  const own = b.style?.align;
  const align = own ?? 'left';
  return (
    <section className="w-full">
      {b.title ? <h2 className={`${own ? '' : 'lp-align'} lp-muted pb-3 pt-3 text-[0.875em]/[calc(1.25/0.875)] font-bold uppercase tracking-wide`} style={own ? { textAlign: own } : undefined}>{b.title}</h2> : null}
      <div className="flex flex-col gap-2">
        {items.map((it, i) => (
          <details key={i} className="lp-card group w-full overflow-hidden" {...ctx.attrs(b)}>
            <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 font-semibold [&::-webkit-details-marker]:hidden">
              {align === 'center' ? <span className="w-5 shrink-0" aria-hidden="true" /> : null}
              <span className="min-w-0 flex-1" style={{ textAlign: align }}>{it.q}</span>
              <Chevron />
            </summary>
            <p className="whitespace-pre-line px-5 pb-4 text-[0.875em]/[calc(1.25/0.875)] opacity-80" style={{ textAlign: align }}>{it.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function DropdownView({ block: b, ctx }: BlockViewProps) {
  const links = b.data?.links ?? [];
  if (!links.length) return null;
  const icon = resolveIcon(b.style, null);
  return (
    <details className="lp-card group w-full overflow-hidden" {...ctx.attrs(b)}>
      <summary data-icon={icon?.size} className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 font-semibold [&::-webkit-details-marker]:hidden">
        {icon?.side === 'left' ? <BlockIconMark icon={icon} images={ctx.images} tone={b.style?.brand} radius={b.style?.iconRadius} /> : <span className="w-5 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 flex-1 text-center">
          {b.title}
          {b.subtitle ? <span className="mt-0.5 block text-[0.75em]/[calc(1/0.75)] font-normal opacity-70">{b.subtitle}</span> : null}
        </span>
        {icon?.side === 'right' ? <BlockIconMark icon={icon} images={ctx.images} tone={b.style?.brand} radius={b.style?.iconRadius} /> : null}
        <Chevron />
      </summary>
      <ul className="flex flex-col gap-1 px-2 pb-2">
        {links.map((l, i) => (
          <li key={i}>
            <a
              href={ctx.hrefFor(b, i)}
              target="_blank"
              rel="noopener noreferrer"
              className="lp-inner-r block px-4 py-3 text-center text-[0.875em]/[calc(1.25/0.875)] font-semibold transition hover:bg-current/10"
            >
              {l.title}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

function FlipView({ block: b, ctx }: BlockViewProps) {
  const front = b.data?.front === 'image' && b.media_id ? { image: ctx.images[b.media_id] } : { text: b.title };
  const back = b.data?.back === 'image' && b.media2_id ? { image: ctx.images[b.media2_id] } : { text: b.subtitle };
  // Nothing on either side yet: leave it out.
  if (!front.image && !front.text && !back.image && !back.text) return null;
  return <LinkFlipCard front={front} back={back} label={b.title} />;
}

/**
 * A sliding banner's words on one line: two equal halves, moved by exactly one
 * half, so the loop has no seam (linkPage.css). Only the first copy is read
 * out, and it's the only one left when a visitor prefers less motion.
 */
function SlidingWords({ b }: { b: LinkBlock }) {
  const d = b.data ?? {};
  const cta = d.cta && b.url ? d.cta : '';
  const chars = b.title.length + (b.subtitle?.length ?? 0) + cta.length + (d.ends ? 16 : 0);
  const repeats = slideRepeats(chars);
  const words = (key: string, first: boolean) => (
    <span key={key} className="lp-slide-item" dir="auto" {...(first ? {} : { 'aria-hidden': true })}>
      <span className="font-extrabold">{b.title}</span>
      {b.subtitle ? <span className="opacity-85">{b.subtitle}</span> : null}
      {d.ends ? <span className="font-bold tabular-nums"><LinkCountdown ends={d.ends} /></span> : null}
      {cta ? <span className="lp-banner-cta">{cta}</span> : null}
    </span>
  );
  return (
    <span className="lp-slide">
      {/* The time follows the length, so long and short words move at the same pace. */}
      <span className="lp-slide-track" style={{ '--lp-slide-s': `${Math.max(10, Math.round((chars + 6) * repeats * 0.2))}s` } as CSSProperties}>
        {[0, 1].map((half) => (
          <span key={half} className="lp-slide-half">
            {Array.from({ length: repeats }, (_, i) => words(`${half}-${i}`, half === 0 && i === 0))}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * A sliding banner: pictures visitors swipe through (native scroll snapping,
 * so it swipes before any script runs), each its own tracked link by index.
 * LinkSlides adds the dots, the arrows and the timer.
 */
function SlidesView({ block: b, ctx }: BlockViewProps) {
  const d = b.data ?? {};
  // Keep each slide's own index: clicks are counted and sent on by it.
  const shown = bannerSlides(b).flatMap((sl, i) => {
    const src = ctx.images[sl.media_id];
    return src ? [{ ...sl, i, src }] : [];
  });
  if (!shown.length) return null;
  return (
    <LinkSlides count={shown.length} every={d.auto ? BANNER_SLIDE_MS : 0}>
      {shown.map((sl, n) => {
        const body = (
          <>
            <Image src={sl.src} alt="" fill sizes="(max-width: 640px) 100vw, 640px" className="lp-banner-pic" draggable={false} />
            {sl.title || (d.cta && sl.url) ? (
              <span className="lp-banner-words" dir="auto">
                {sl.title ? <span className="block font-extrabold">{sl.title}</span> : null}
                {d.cta && sl.url ? <span className="lp-banner-cta">{d.cta}</span> : null}
              </span>
            ) : null}
          </>
        );
        return (
          <li key={sl.i} className="lp-slides-item" aria-label={`${n + 1} of ${shown.length}`}>
            {sl.url ? (
              <a href={ctx.hrefFor(b, sl.i)} target="_blank" rel="noopener noreferrer" className="lp-banner" data-look="image" draggable={false} aria-label={sl.title ? undefined : `Slide ${n + 1}`}>
                {body}
              </a>
            ) : (
              <div className="lp-banner" data-look="image">{body}</div>
            )}
          </li>
        );
      })}
    </LinkSlides>
  );
}

/**
 * A banner: a strip in the accent colour, or a picture with its words over
 * it; the whole banner is the link when it has one. A countdown ticks toward
 * data.ends, and a strip can slide its words across in a loop (data.slide).
 */
function BannerView({ block: b, ctx }: BlockViewProps) {
  const d = b.data ?? {};
  if (d.look === 'slides') return <SlidesView block={b} ctx={ctx} />;
  const pic = d.look === 'image' && b.media_id ? ctx.images[b.media_id] : undefined;
  if (d.look === 'image' ? !pic : !b.title) return null;
  const slide = !!d.slide && d.look !== 'image';
  const body = slide ? (
    <SlidingWords b={b} />
  ) : (
    <>
      {pic ? (
        <Image src={pic} alt="" fill sizes="(max-width: 640px) 100vw, 640px" className="lp-banner-pic" />
      ) : null}
      {b.title || b.subtitle || d.ends || (d.cta && b.url) ? (
        <span className="lp-banner-words">
          {b.title ? <span className="block font-extrabold">{b.title}</span> : null}
          {b.subtitle ? <span className="mt-0.5 block text-[0.875em]/[calc(1.25/0.875)] opacity-85">{b.subtitle}</span> : null}
          {d.ends ? <span className="mt-1.5 block text-[0.875em]/[calc(1.25/0.875)] font-bold tabular-nums"><LinkCountdown ends={d.ends} /></span> : null}
          {d.cta && b.url ? <span className="lp-banner-cta">{d.cta}</span> : null}
        </span>
      ) : null}
    </>
  );
  const attrs = { className: 'lp-banner', 'data-look': d.look === 'image' ? 'image' : 'text', ...(slide ? { 'data-slide': '' } : {}) } as const;
  return b.url ? (
    <a href={ctx.hrefFor(b)} target="_blank" rel="noopener noreferrer" {...attrs} aria-label={pic && !b.title ? 'Banner' : undefined}>
      {body}
    </a>
  ) : (
    <div {...attrs}>{body}</div>
  );
}

/**
 * The creator's own clip: with play controls (nothing downloads until it's
 * played, beyond the still frame), or a silent loop that plays itself
 * (the still frame instead for reduced motion or data saver).
 */
function VideoView({ block: b, ctx }: BlockViewProps) {
  const id = b.media_id;
  const src = id ? ctx.images[`clip:${id}`] : undefined;
  if (!id || !src) return null;
  const poster = ctx.images[`poster:${id}`];
  const aspect = VIDEO_ASPECTS.find((a) => a.value === b.data?.aspect) ?? VIDEO_ASPECTS[0];
  return (
    <figure className="lp-video w-full" data-aspect={aspect.value}>
      <div className="lp-clip" style={{ aspectRatio: aspect.css }}>
        {b.data?.loop ? (
          <LinkCoverVideo src={src} poster={poster} />
        ) : (
          <video src={src} poster={poster} controls playsInline preload={poster ? 'none' : 'metadata'} aria-label={b.title || 'Video'} />
        )}
      </div>
      {b.title ? <figcaption className="lp-align lp-muted mt-2 text-[0.875em]/[calc(1.25/0.875)]">{b.title}</figcaption> : null}
    </figure>
  );
}

/**
 * A photo from the creator's device: the picture at its own shape, an
 * optional caption, and a link when one is set.
 */
function ImageView({ block: b, ctx }: BlockViewProps) {
  const src = b.media_id ? ctx.images[b.media_id] : undefined;
  if (!src) return null;
  const measured = b.media_id ? ctx.dims[b.media_id] : undefined;
  const w = b.data?.media_width ?? measured?.width;
  const h = b.data?.media_height ?? measured?.height;
  const body = (
    <>
      {w && h ? (
        <Image src={src} alt={b.title || ''} width={w} height={h} sizes="(max-width: 640px) 100vw, 640px" className="lp-photo-pic" />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={b.title || ''} loading="lazy" decoding="async" className="lp-photo-pic" />
      )}
      {b.title ? <figcaption className="lp-photo-cap">{b.title}</figcaption> : null}
    </>
  );
  return b.url ? (
    <a href={ctx.hrefFor(b)} target="_blank" rel="noopener noreferrer" className="lp-photo lp-lift" {...ctx.attrs(b)}>
      {body}
    </a>
  ) : (
    <figure className="lp-photo" {...ctx.attrs(b)}>{body}</figure>
  );
}

/**
 * A collection: links or products laid out as a list (the page's own
 * buttons), a grid, a carousel that swipes, or a showcase (the first one
 * large, the rest in a grid). Each item is its own tracked link (by index,
 * like a dropdown's links). A sold-out product is shown but isn't a link; the
 * buy button shows on items with a price, or when the button's words are set.
 */
function CollectionView({ block: b, ctx }: BlockViewProps) {
  const d = b.data ?? {};
  const items = d.items ?? [];
  if (!items.length) return null;
  const buy = d.buy || 'Buy';
  const layout = d.shop === 'row' || d.shop === 'list' || d.shop === 'showcase' ? d.shop : 'grid';
  const list = layout === 'list';
  return (
    <section className="lp-shop w-full" data-shop={layout}>
      {b.title ? <h2 className="lp-align lp-muted pb-3 pt-3 text-[0.875em]/[calc(1.25/0.875)] font-bold uppercase tracking-wide">{b.title}</h2> : null}
      <ul className="lp-shop-list">
        {items.map((it, i) => {
          const img = it.media_id ? ctx.images[it.media_id] : undefined;
          const showBuy = !it.sold && (!!it.price || !!d.buy);
          const inner = (
            <>
              {list && !img ? null : (
              <span className="lp-shop-pic" {...(img ? {} : { 'data-empty': '' })}>
                {img ? (
                  <Image src={img} alt="" fill sizes="(max-width: 480px) 45vw, 240px" />
                ) : (
                  <span className="lp-shop-initial" aria-hidden="true">{it.title.trim().charAt(0).toUpperCase()}</span>
                )}
                {it.sold ? (
                  <span className="lp-shop-sold">Sold out</span>
                ) : salePct(it.price, it.was) ? (
                  <span className="lp-shop-sale">−{salePct(it.price, it.was)}%</span>
                ) : null}
              </span>
              )}
              <span className="lp-shop-words">
                <span className="line-clamp-2 block font-bold">{it.title}</span>
                {it.price ? (
                  <span className="lp-shop-price">
                    {it.was ? (
                      <s className="opacity-60">
                        <span className="sr-only">Was </span>
                        {it.was}
                      </s>
                    ) : null}
                    <span>{it.price}</span>
                  </span>
                ) : null}
              </span>
              {showBuy ? <span className="lp-shop-buy">{buy}</span> : null}
            </>
          );
          const surface = list ? 'lp-btn' : 'lp-card';
          return (
            <li key={i}>
              {it.sold ? (
                <div className={`${surface} lp-shop-item`} data-sold="" {...(it.price ? productAttr({ title: it.title, price: it.price, was: it.was, img, sold: true }) : {})}>{inner}</div>
              ) : (
                <a
                  href={ctx.hrefFor(b, i)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${surface} lp-lift lp-shop-item`}
                  {...(list ? ctx.tall : {})}
                  // Products (priced) open the sheet; a plain link in a links collection just goes.
                  {...(it.price ? productAttr({ title: it.title, price: it.price, was: it.was, img, buy: d.buy }) : {})}
                >
                  {inner}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A form visitors fill in right on the page (lib/linkForms). The questions
 * render on the server; typing, uploads and sending happen in LinkForm.
 */
function FormView({ block: b, ctx }: BlockViewProps) {
  const fields = b.data?.fields ?? [];
  if (!fields.length) return null;
  const cover = b.media_id ? ctx.images[b.media_id] : undefined;
  const measured = b.media_id ? ctx.dims[b.media_id] : undefined;
  const w = b.data?.media_width ?? measured?.width;
  const h = b.data?.media_height ?? measured?.height;
  // Each question's own picture (signed full size) or clip (clip:<id>, still frame poster:<id>).
  const media: Record<string, QuestionMediaSrc> = {};
  for (const f of fields) {
    if (!f.media) continue;
    const id = f.media.id;
    if (f.media.kind === 'video') {
      const src = ctx.images[`clip:${id}`];
      if (src) media[f.id] = { kind: 'video', src, poster: ctx.images[`poster:${id}`] };
    } else if (ctx.images[id]) {
      media[f.id] = { kind: 'image', src: ctx.images[id], width: ctx.dims[id]?.width, height: ctx.dims[id]?.height };
    }
  }
  return (
    <LinkForm
      blockId={b.id}
      handle={ctx.formHandle ?? null}
      title={b.title}
      intro={b.subtitle}
      cover={cover}
      coverSize={w && h ? { width: w, height: h } : undefined}
      fields={fields}
      media={media}
      submit={b.data?.submit}
      thanks={b.data?.thanks}
      gate={cleanFormGate(b.data)}
      button={formButtonLook(b.data)}
    />
  );
}

/**
 * A Google Map of a place (keyless embed: nothing loads until it scrolls
 * near) with Google's own "Open in Maps" box; on phones a tap opens Google Maps.
 */
function MapView({ block: b, ctx }: BlockViewProps) {
  const place = b.data?.place?.trim();
  if (!place) return null;
  const shape = MAP_ASPECTS.find((a) => a.value === b.data?.shape) ?? MAP_ASPECTS[0];
  return (
    <figure className="lp-map lp-card w-full overflow-hidden">
      <div className="relative">
        <iframe
          src={mapEmbedSrc(place, b.data?.zoom, !!b.data?.sat)}
          title={b.title ? `Map: ${b.title}` : `Map of ${place}`}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          allowFullScreen
          className="block w-full border-0"
          style={{ aspectRatio: shape.css }}
        />
        {/* Phones: a map inside the page traps the thumb (scrolls and pinches
            move the map, not the page), so a tap opens Google Maps instead. */}
        {ctx.editing ? null : (
          <a
            href={mapPlaceUrl(place)}
            target="_blank"
            rel="noopener noreferrer"
            className="lp-map-open"
            aria-label={`Open ${b.title || place} in Google Maps`}
          />
        )}
      </div>
    </figure>
  );
}

/** A countdown (p209): its look, words, the message when it's over and an optional button. */
function CountdownView({ block: b, ctx }: BlockViewProps) {
  const d = b.data ?? {};
  if (!d.ends) return null;
  return (
    <LinkCountdownBlock
      ends={d.ends}
      timer={d.timer}
      title={b.title}
      subtitle={b.subtitle}
      done={d.done}
      hideAfter={d.after === 'hide'}
      href={b.url ? ctx.hrefFor(b) : undefined}
      cta={d.cta}
      attrs={ctx.attrs(b)}
    />
  );
}

export const BLOCK_VIEWS: Record<LinkBlockKind, (p: BlockViewProps) => ReactNode> = {
  link: LinkView,
  product: ProductView,
  embed: EmbedView,
  social: SocialView,
  header: HeaderView,
  faq: FaqView,
  dropdown: DropdownView,
  flip: FlipView,
  banner: BannerView,
  video: VideoView,
  image: ImageView,
  collection: CollectionView,
  form: FormView,
  map: MapView,
  countdown: CountdownView,
};

/** One block, drawn by its kind's view. */
export function BlockView(p: BlockViewProps) {
  const View = BLOCK_VIEWS[p.block.kind];
  return View ? <View {...p} /> : null;
}

