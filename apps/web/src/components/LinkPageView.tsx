import { Fragment, type CSSProperties, type ReactNode } from 'react';
import Image from 'next/image';
import { MapPin } from 'lucide-react';
import './linkPage.css';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { cleanProfile, hasProfile, isBigHeader, isFormPage, pagePath } from '@/lib/linkProfile';
import { badgeText, type Identity } from '@/lib/linkVerify';
import LinkQrCorner from '@/components/LinkQrCorner';
import LinkProductSheet from '@/components/LinkProductSheet';
import { qrItems } from '@/lib/linkQr';
import { PRIVACY_URL, SITE_URL, SUPPORT_EMAIL, TERMS_URL } from '@/lib/instance';

/** Report, Privacy and Terms under a page: whichever this instance has set up. */
function footerLinks(handle: string): { label: string; href: string; external: boolean }[] {
  const out: { label: string; href: string; external: boolean }[] = [];
  if (SUPPORT_EMAIL) {
    const subject = encodeURIComponent(`Report @${handle}`);
    const body = encodeURIComponent(`Page: ${SITE_URL}/@${handle}\n\nWhat is wrong with it?\n`);
    out.push({ label: 'Report', href: `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`, external: false });
  }
  if (PRIVACY_URL) out.push({ label: 'Privacy', href: PRIVACY_URL, external: true });
  if (TERMS_URL) out.push({ label: 'Terms', href: TERMS_URL, external: true });
  return out;
}
import LinkTabs from '@/components/LinkTabs';
import SosialBolt from '@/components/SosialBolt';
import { LazyCoverVideo as LinkCoverVideo, LazyInteractions as LinkInteractions, LazyLiquidBackground as LinkLiquidBackground, LazyLiveBackground as LinkLiveBackground, LazyMotionBackground as LinkMotionBackground, LazyParallaxBackground as LinkParallaxBackground, LazyPixelBackground as LinkPixelBackground, LazySilkBackground as LinkSilkBackground, LazyStickers as LinkStickers, LazyTiltPrompt as LinkTiltPrompt, LazyVideoBackground as LinkVideoBackground } from '@/components/LinkLazy';
import type { Sticker } from '@/lib/linkStickers';
import { BlockView, BRANDS, type BlockContext } from '@/components/linkBlocks/views';
import { cleanTune, contrast, overrideVars, readableOn } from '@/lib/linkDesign';
import { cleanBlockStyle, CORNERS_PX, isStylable } from '@/lib/linkBlockStyle';
import { cellSize, resolveLayout, resolveShopLayout } from '@/lib/linkLayout';
import { blockSpot, blockTab, type PageSpot } from '@/lib/linkBlocks';
import { blockMotion, cleanBlockMotion, cleanPageMotion, hasMotion, interactionsOf, motionVars } from '@/lib/linkMotion';
import { bgCss, BLOCKS, resolveLook, type LinkBlock, type LinkLatestPost, type LinkPage } from '@/lib/linkPage';
import { isParallaxBg } from '@/lib/linkParallax';

/**
 * The link page itself: shared by the public page (server, real click
 * tracking) and the editor's live preview (client). No hooks and no data
 * fetching, so it renders the same in both places. Look = theme preset +
 * the user's Appearance overrides (lib/linkPage resolveLook).
 */
export default function LinkPageView({
  page,
  blocks,
  images,
  latest = [],
  verified = [],
  hrefFor,
  compact = false,
  loadFont = true,
  wrapBlock,
  onStickerMove,
  selectedSticker = null,
  onStickerSelect,
  dims = {},
  nameTag: NameTag = 'h1',
}: {
  page: Pick<LinkPage, 'handle' | 'title' | 'bio' | 'avatar_media_id' | 'theme' | 'appearance' | 'show_branding' | 'show_latest_posts' | 'layout' | 'profile'>;
  blocks: LinkBlock[];
  /** Signed image URLs by media id. */
  images: Record<string, string>;
  latest?: LinkLatestPost[];
  /** Where a button goes (the click-tracking redirect on the public page);
   *  `item` is a link's index inside a dropdown. */
  hrefFor: (b: LinkBlock, item?: number) => string;
  /** Preview inside the editor's phone frame. */
  compact?: boolean;
  /** Load the font stylesheet here. The editor loads every font itself, because
   *  a new hoisted stylesheet suspends the page and remounts the editor. */
  loadFont?: boolean;
  /** The name's element: a sample page shown inside another page (the landing) must not add a second h1. */
  nameTag?: 'h1' | 'p';
  /** Editor only: wrap each block (selection outline, click to select). The public page passes nothing. */
  wrapBlock?: (b: LinkBlock, node: ReactNode) => ReactNode;
  /** Checked accounts for the verified-owner badge (lib/linkVerify); empty = no badge. */
  verified?: Identity[];
  /** Editor only: stickers can be dragged; called with the dropped one. */
  onStickerMove?: (index: number, s: Sticker) => void;
  /** Editor only: the sticker whose resize/rotate handle is showing. */
  selectedSticker?: number | null;
  onStickerSelect?: (index: number | null) => void;
  /** Intrinsic sizes for photo-block media (public page); absent in the editor. */
  dims?: Record<string, { width: number; height: number }>;
}) {
  // The look is CSS variables on the root (lib/linkDesign); classes in
  // linkPage.css read them: lp-btn for buttons, lp-card for panels.
  const look = resolveLook(page.theme, page.appearance);
  const t = look.tokens;
  const tall: Record<string, string> = t.button.height !== null ? { 'data-lp-tall': '' } : {};
  const shown = blocks.filter((b) => b.visible).sort((a, b) => a.position - b.position);
  // Icons go in the row under the bio, everything else in the body (BLOCKS[kind].zone).
  const socials = shown.filter((b) => BLOCKS[b.kind]?.zone === 'icons' && (b.url || b.data?.email));
  // Where each block goes (lib/linkBlocks blockSpot): banners pinned to the top
  // and countdowns placed at the top, under the header or at the bottom leave
  // the links; the rest is the body.
  const inSpot = (spot: PageSpot) => shown.filter((b) => BLOCKS[b.kind]?.zone !== 'icons' && blockSpot(b) === spot);
  const topSpot = inSpot('top');
  const pinned = inSpot('banner');
  const belowSpot = inSpot('below');
  const bottomSpot = inSpot('bottom');
  const body = inSpot('links');
  const tune = cleanTune(page.appearance?.tune);
  // A block's own look (lib/linkBlockStyle): buttons override the button
  // variables, a dropdown (a panel) the card ones. Nothing set, nothing added.
  const attrs: BlockContext['attrs'] = (b) => {
    // FAQ items are cards, so a custom look there overrides the card variables.
    const cardRole = b.kind === 'dropdown' || b.kind === 'faq';
    if (!isStylable(b.kind) && !cardRole) return {};
    const st = cleanBlockStyle(b.style);
    const out: { style?: CSSProperties; 'data-align'?: string } = {};
    if (st.material || st.color || st.text) {
      out.style = (cardRole ? overrideVars('card', t.card, st, tune) : overrideVars('btn', t.button, st, tune)) as CSSProperties;
    }
    // Its own corners win over the page's and over a hand-drawn material's wobble.
    if (cardRole && st.corners) {
      const r = `${CORNERS_PX[st.corners]}px`;
      out.style = { ...out.style, '--lp-card-r': r, '--lp-card-shape': r } as CSSProperties;
    }
    if (st.align) out['data-align'] = st.align;
    return out;
  };
  // Forms send only from the real page: the editor's preview (wrapBlock) shows them without sending.
  const ctx: BlockContext = { images, hrefFor, tall, text: look.fg, attrs, dims, formHandle: wrapBlock ? null : page.handle, editing: !!wrapBlock };
  const inner = (b: LinkBlock) => (wrapBlock ? wrapBlock(b, <BlockView block={b} ctx={ctx} />) : <BlockView block={b} ctx={ctx} />);
  const draw = (b: LinkBlock) =>
    wrapBlock ? <Fragment key={b.id}>{wrapBlock(b, <BlockView block={b} ctx={ctx} />)}</Fragment> : <BlockView key={b.id} block={b} ctx={ctx} />;
  // Motion (lib/linkMotion): only a page that uses it gets the wrappers and
  // attributes, so a page without motion keeps its markup exactly.
  const pm = cleanPageMotion(page.appearance?.motion);
  const anyMotion = hasMotion(pm) || body.some((b) => Object.keys(cleanBlockMotion(b.style)).length > 0);
  /** Its place in line when blocks arrive one after another (0 = the header, 1 = the icons). */
  const place = (i: number) => (pm.stagger ? ({ '--lp-i': i } as CSSProperties) : undefined);
  const motionAttrs = (b: LinkBlock, i: number) => {
    const m = blockMotion(pm, cleanBlockMotion(b.style));
    return { ...(m.enter ? { 'data-enter': m.enter } : {}), ...(m.hover ? { 'data-hover': m.hover } : {}), style: place(i) };
  };
  const enterAttrs = (i: number) => (pm.enter ? { 'data-enter': pm.enter, style: place(i) } : {});
  // Scroll and pointer effects (components/LinkInteractions): only pages that use one get the script.
  const effects = interactionsOf(pm);
  // Stack (one column) or a bento grid (lib/linkLayout; drawn by linkPage.css).
  // Links and Shop can have layouts of their own; the container exists when
  // either is a grid.
  const layout = resolveLayout(page.layout);
  const shopLayout = resolveShopLayout(page.layout);
  const grid = layout.mode === 'grid' || (layout.tabs && shopLayout.mode === 'grid');
  // Links / Shop pills (lib/linkBlocks blockTab): on whenever Shop mode is
  // on. Both lists render; LinkTabs hides one.
  const linksBody = layout.tabs ? body.filter((b) => blockTab(b) === 'links') : body;
  const shopBody = layout.tabs ? body.filter((b) => blockTab(b) === 'shop') : [];
  // Shop mode on = the Links / Shop pill always shows. An empty side gets a
  // short note instead of a blank panel.
  const tabbed = layout.tabs;
  const avatar = page.avatar_media_id ? images[page.avatar_media_id] : undefined;
  // The profile header's extras (lib/linkProfile); none set = the header as it was.
  const prof = cleanProfile(page.profile);
  // Hero, poster and blob headers show the picture large: its full-size copy (avatar:<id>), else the thumbnail.
  const bigHeader = isBigHeader(prof.header);
  const bigAvatar = bigHeader && page.avatar_media_id ? images[`avatar:${page.avatar_media_id}`] ?? avatar : undefined;
  // The corner's Sosial bolt is yellow: on a button that's yellow too (or a see-through one over a
  // yellow page), that one button turns Sosial ink, keeping the page's button shape, so the logo shows.
  const cornerBehind = ['outline', 'glass', 'liquid'].includes(t.button.material) ? look.bgColor : t.button.color;
  const cornerInk = (contrast(cornerBehind, '#FDD206') ?? 21) < 1.3; // yellows (~1.1-1.2), not white (1.46)
  const name = page.title.trim() || `@${page.handle}`;
  const bgImage = look.bgImageId ? images[`bg:${look.bgImageId}`] ?? images[look.bgImageId] : undefined;
  // Background extras (lib/linkBackground). Each adds its attribute, variable
  // or layer only when set, so a page without them is exactly as it was.
  const cssUrl = (u: string) => `url("${u.replace(/"/g, '%22')}") center / cover no-repeat`;
  const desk = look.bgDesktop;
  const deskImage = desk?.kind === 'image' && desk.media_id ? images[`bgd:${desk.media_id}`] ?? images[desk.media_id] : undefined;
  const deskCss = desk ? (desk.kind === 'image' ? (deskImage ? `${cssUrl(deskImage)}, ${desk.color}` : desk.color) : bgCss(desk.kind, desk.color, desk.color2 ?? desk.color)) : null;
  /** A still picture, blurred: drawn in its own layer (a root background can't be blurred). */
  const blurLayer = look.bgBlur > 0 && !!bgImage && !look.bgMotion;
  /** Layers the phone background draws, hidden where the desktop one takes over. */
  const phoneOnly = desk ? 'lp-bg-mobile' : '';
  const framed = compact && (!!look.bgOverlay || !!desk || pm.parallax || pm.spotlight);
  /** Parallax moves a still background in its own layer: a picture, a gradient or a pattern. */
  const parallax = pm.parallax && !look.bgMotion && !look.bgVideoId && !blurLayer && (!!bgImage || ['gradient', 'polka', 'stripe', 'waves', 'zigzag', 'grid'].includes(look.bgKind));
  /** Cut-paper and pixel pages print their pictures differently (linkPage.css). */
  const collage = t.button.material === 'collage' || t.card.material === 'collage';
  const pixel = t.button.material === 'pixel' || t.card.material === 'pixel';
  const quest = t.button.material === 'quest' || t.card.material === 'quest';

  const avatarEl = bigAvatar ? (
    <Image src={bigAvatar} alt="" width={1080} height={1080} sizes="(max-width: 640px) 100vw, 576px" priority className="lp-avatar lp-avatar-big object-cover" />
  ) : avatar ? (
    // The profile picture is usually the first thing painted: fetch it early
    // and never let it shift the layout. Sized for how big it really shows
    // (the page's picture size, a little over for text scaling) at quality 90:
    // a 96px copy stretched to 130+ screen pixels blurred its edge and any ring
    // drawn in the picture.
    <Image src={avatar} alt="" width={320} height={320} sizes={`${Math.round((t.avatar.size ?? 104) * 1.15)}px`} quality={90} priority className="lp-avatar object-cover" />
  ) : (
    <span
      className="lp-avatar grid place-items-center text-[1.875em]/[calc(2.25/1.875)] font-bold"
      // Outline pages: a circle in the text colour, its letter in the accent text colour if that reads on it.
      style={{ background: look.btnBg === 'transparent' ? look.btnFg : look.btnBg, color: look.btnBg === 'transparent' ? readableOn(look.btnFg, look.accentFg) : look.btnFg }}
    >
      {name.replace(/^@/, '').charAt(0).toUpperCase()}
    </span>
  );
  // The verified-owner badge (lib/linkVerify, p193): a check on the profile
  // picture that says, when tapped, which accounts Sosial checked. A popover, so no script.
  const badge = verified.length ? (
    <button type="button" popoverTarget="lp-verified" className="lp-verified" aria-label="Verified owner: show what was checked">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path className="lp-verified-seal" d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
        <path className="lp-verified-tick" d="m9 12 2 2 4-4" />
      </svg>
    </button>
  ) : null;
  const badgeNote = verified.length ? (
    <div id="lp-verified" popover="auto" className="lp-verified-note">
      <strong className="block">Verified owner</strong>
      <span className="mt-1 block">{badgeText(verified)}</span>
      <span className="mt-1 block opacity-70">Checked by Sosial with the account’s own sign-in. Not an identity check.</span>
    </div>
  ) : null;
  // The verified check sits on the profile picture's corner; with no picture shown (or one that fills
  // the page's width, hero and poster), after the name.
  const onPicture = verified.length > 0 && prof.avatar !== 'hide' && prof.header !== 'hero' && prof.header !== 'poster';
  const avatarShown = onPicture ? (
    <span className="lp-avatar-wrap">
      {avatarEl}
      {badge}
    </span>
  ) : (
    avatarEl
  );
  const nameBadge = onPicture ? null : badge;
  // The social icon row: under the bio, or under the links (profile.socials).
  const socialsBottom = prof.socials === 'bottom';
  const iconRow = (
    <div className={`lp-justify ${socialsBottom ? '' : 'mt-4 '}flex w-full flex-wrap gap-3`} {...(socialsBottom ? {} : enterAttrs(1))}>
      {socials.map((s) => draw(s))}
    </div>
  );
  const cover = prof.cover && !bigHeader ? images[`cover:${prof.cover.media_id}`] ?? (prof.cover.kind === 'image' ? images[prof.cover.media_id] : undefined) : undefined;

  /** One tab's blocks: a grid of tiles or a stack, exactly as the page draws them. */
  const bodyList = (list: LinkBlock[], tab = layout) =>
    tab.mode === 'grid' ? (
      <div
        className="lp-grid w-full"
        style={{ '--lp-cols': tab.cols, '--lp-cols-sm': tab.colsSm, '--lp-row': `${tab.row}px` } as CSSProperties}
      >
        {list.map((b, i) => {
          const size = cellSize(b.layout, BLOCKS[b.kind]?.grid ?? {}, tab.cols, tab.colsSm);
          return (
            <div key={b.id} className={anyMotion ? 'lp-cell lp-m' : 'lp-cell'} data-w={size.w} data-sm={size.sm} data-h={size.h} {...(anyMotion ? motionAttrs(b, i + 2) : {})}>
              {inner(b)}
            </div>
          );
        })}
      </div>
    ) : (
      <div className="lp-stack flex w-full flex-col">
        {anyMotion
          ? list.map((b, i) => (
              <div key={b.id} className="lp-m" {...motionAttrs(b, i + 2)}>
                {inner(b)}
              </div>
            ))
          : list.map((b) => draw(b))}
      </div>
    );

  /** A short card when a tab has nothing in it yet. */
  const tabEmpty = (text: string) => (
    <p className="lp-card px-4 py-8 text-center text-[0.875em] opacity-70">{text}</p>
  );

  // A form page (profile.kind 'form'): its first visible form is the page,
  // Google Forms style, with the profile above it only when asked for.
  const formPage = isFormPage(prof);
  const theForm = formPage ? shown.find((b) => b.kind === 'form') : undefined;
  const formBody = formPage ? (
    <>
      {prof.formHeader ? (
        <div className="lp-head lp-form-head mb-6 flex w-full flex-col" {...enterAttrs(0)}>
          {prof.avatar === 'hide' ? null : avatarShown}
          <NameTag className="lp-name mt-3 text-[1.125em]/[calc(1.5/1.125)] font-extrabold tracking-tight [text-wrap:balance]">{name}{nameBadge}</NameTag>
          {badgeNote}
          {page.bio.trim() ? <p className="lp-muted mt-1 max-w-sm whitespace-pre-line text-[0.875em]/[calc(1.25/0.875)]">{page.bio}</p> : null}
        </div>
      ) : (
        <NameTag className="sr-only">{name}</NameTag>
      )}
      {theForm ? <div className="w-full" {...enterAttrs(1)}>{draw(theForm)}</div> : tabEmpty('This form isn’t ready yet.')}
    </>
  ) : null;

  return (
    <div
      data-link-page=""
      {...(t.leading !== null ? { 'data-lp-leading': '' } : {})}
      {...(t.tracking !== null ? { 'data-lp-tracking': '' } : {})}
      {...(t.weight !== null ? { 'data-lp-weight': '' } : {})}
      {...(t.button.shadow && t.button.shadow !== 'none' ? { 'data-lp-btn-shadow': '' } : {})}
      {...(look.bgOverlay ? { 'data-lp-overlay': '' } : {})}
      {...(desk ? { 'data-lp-bg-d': '' } : {})}
      {...(framed ? { 'data-lp-in-frame': '' } : {})}
      {...(collage ? { 'data-lp-collage': '' } : {})}
      {...(t.card.material === 'collage' ? { 'data-lp-card-collage': '' } : {})}
      {...(pixel ? { 'data-lp-pixel': '' } : {})}
      {...(quest ? { 'data-lp-quest': '' } : {})}
      style={{
        ...(look.vars as CSSProperties),
        ...(anyMotion ? motionVars(pm) : {}),
        ...(look.bgOverlay ? { '--lp-overlay': look.bgOverlay } : {}),
        ...(deskCss ? { '--lp-bg-d': deskCss } : {}),
        // A moving, blurred or parallax background draws itself in its own layer; this is the colour under it.
        background: look.bgMotion || look.bgVideoId || blurLayer || parallax ? look.bgColor : bgImage ? `url("${bgImage.replace(/"/g, '%22')}") center / cover no-repeat, ${look.bgColor}` : look.background,
      } as CSSProperties}
      className={`lp-root relative isolate flex w-full flex-col items-center ${compact ? 'min-h-full px-4 pb-8 pt-14' : 'lp-fill px-4 pb-10 pt-16 sm:pt-20'}`}
    >
      {quest ? (
        <div className="lp-quest-hud" aria-hidden="true">
          <span className="lp-quest-hearts">♥ ♥ ♥ ♥ ♥</span>
          <span className="lp-quest-level"><i />Lv. 1</span>
        </div>
      ) : null}
      {look.bgVideoId ? (
        <LinkVideoBackground
          src={images[`bg:${look.bgVideoId}`]}
          poster={images[`poster:${look.bgVideoId}`]}
          tint={look.bgColor}
          compact={compact}
          {...(look.bgBlur ? { blur: look.bgBlur } : {})}
          {...(desk ? { phoneOnly: true } : {})}
        />
      ) : isParallaxBg(look.bgKind) ? (
        <LinkParallaxBackground scene={look.bgKind} compact={compact} speed={t.speed} motion={look.bgMotion} {...(phoneOnly ? { className: phoneOnly } : {})} />
      ) : look.bgKind === 'pixel' ? (
        <LinkPixelBackground color={look.bgColor} color2={look.bgColor2} compact={compact} speed={t.speed} still={!look.bgMotion} {...(phoneOnly ? { className: phoneOnly } : {})} />
      ) : look.bgMotion && (look.bgKind === 'topo' || look.bgKind === 'tunnel' || look.bgKind === 'ascii') ? (
        <LinkLiveBackground kind={look.bgKind} color={look.bgColor} color2={look.bgColor2} color3={look.bgColor3} compact={compact} speed={t.speed} {...(phoneOnly ? { className: phoneOnly } : {})} />
      ) : look.bgMotion && (look.bgKind === 'liquid' || look.bgKind === 'sand') ? (
        <LinkLiquidBackground sand={look.bgKind === 'sand'} color={look.bgColor} color2={look.bgColor2} compact={compact} speed={t.speed} {...(phoneOnly ? { className: phoneOnly } : {})} />
      ) : look.bgMotion && look.bgKind === 'silk' ? (
        <LinkSilkBackground color={look.bgColor} color2={look.bgColor2} compact={compact} speed={t.speed} {...(phoneOnly ? { className: phoneOnly } : {})} />
      ) : look.bgMotion ? (
        <LinkMotionBackground
          kind={look.bgKind}
          color={look.bgColor}
          color2={look.bgColor2}
          image={bgImage}
          compact={compact}
          speed={t.speed}
          {...(look.bgBlur ? { blur: look.bgBlur } : {})}
          {...(phoneOnly ? { className: phoneOnly } : {})}
        />
      ) : parallax ? (
        <div
          aria-hidden="true"
          data-lp-parallax=""
          className={`${compact ? 'absolute' : 'fixed lp-bg-tall'} ${phoneOnly}`}
          style={{ ...(compact ? { height: '130%' } : {}), background: bgImage ? `${cssUrl(bgImage)}, ${look.bgColor}` : look.background }}
        />
      ) : blurLayer ? (
        <div
          aria-hidden="true"
          className={`pointer-events-none -inset-8 -z-10 ${compact ? 'absolute' : 'fixed lp-bg-fixed'} ${phoneOnly}`}
          style={{ background: `${cssUrl(bgImage!)}, ${look.bgColor}`, filter: `blur(${look.bgBlur}px)` }}
        />
      ) : null}
      {/* A page that fits the screen doesn't scroll or bounce (iOS rubber-band, pull-to-refresh); a long one scrolls as usual. */}
      {compact ? null : <style>{'html,body{overscroll-behavior:none}'}</style>}
      {!compact && avatar && !bigAvatar ? <link rel="preload" as="image" href={avatar} fetchPriority="high" /> : null}
      {!compact && cover ? <link rel="preload" as="image" href={cover} fetchPriority="high" /> : null}
      {loadFont && (look.fontHref || look.titleFontHref) ? (
        <>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        </>
      ) : null}
      {loadFont && look.fontHref ? <link rel="stylesheet" href={look.fontHref} precedence="default" /> : null}
      {loadFont && look.titleFontHref ? <link rel="stylesheet" href={look.titleFontHref} precedence="default" /> : null}
      {look.stickers.length ? (
        <LinkStickers
          stickers={look.stickers}
          {...(onStickerMove ? { onMove: onStickerMove } : {})}
          selected={selectedSticker}
          {...(onStickerSelect ? { onSelect: onStickerSelect } : {})}
        />
      ) : null}
      {/* iPhones ask before the background may follow the tilt: a small button offers it. */}
      {look.bgMotion && !compact ? <LinkTiltPrompt /> : null}
      {effects.length ? <LinkInteractions effects={effects} compact={compact} intensity={pm.intensity ?? 1} /> : null}
      {/* Corners: the Sosial logo top left (with the page's branding, so a plan
          that hides "Made with Sosial" hides it too) and Share top right, both
          drawn as page buttons so they follow the button settings. */}
      <div className={`lp-corners pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between ${compact ? 'p-2.5' : 'p-3 sm:p-4'}`}>
        {page.show_branding ? (
          <a
            href={SITE_URL}
            target="_blank"
            rel="noopener"
            aria-label="Made with Sosial"
            title="Made with Sosial"
            className={`lp-btn lp-corner pointer-events-auto grid place-items-center ${compact ? 'h-8 w-8' : 'h-10 w-10'}`}
            {...(cornerInk ? { style: { background: '#1C1A14', borderColor: '#1C1A14' } } : {})}
          >
            {/* The real Sosial bolt (public/brand/sosial-bolt.svg); a faint shadow keeps it apart from a yellow button. */}
            <SosialBolt className={`lp-corner-bolt ${compact ? 'h-4' : 'h-5'} w-auto`} />
          </a>
        ) : (
          <span />
        )}
        <span className="pointer-events-auto">
          <LinkQrCorner
            items={qrItems(prof.qr, blocks, `${SITE_URL}${pagePath(page)}`, name, prof.qrLook)}
            handle={page.handle}
            title={name}
            look={prof.qrLook}
            accent={look.accent}
            accentFg={look.accentFg}
            branded={page.show_branding}
            compact={compact}
          />
        </span>
      </div>
      <div className="lp-col flex w-full flex-col items-center" {...(grid && !formPage ? { 'data-lp-grid': '' } : {})} {...(formPage ? { 'data-lp-form': '' } : {})}>
        {formPage ? formBody : (<>
        {topSpot.length || pinned.length ? (
          <div className="lp-pinned mb-6 flex w-full flex-col gap-2">
            {topSpot.map((b) => draw(b))}
            {pinned.map((b) => draw(b))}
          </div>
        ) : null}
        {hasProfile(prof) ? (
          // The profile header (lib/linkProfile): a cover, the picture beside or above the name, a headline and a location.
          <div className="lp-head lp-prof flex w-full flex-col" {...(prof.header ? { 'data-lp-header': prof.header } : {})} {...(cover ? { 'data-lp-cover': '' } : {})} {...enterAttrs(0)}>
            {cover ? (
              <div className="lp-cover" aria-hidden="true">
                {prof.cover!.kind === 'video' ? (
                  <LinkCoverVideo src={cover} poster={images[`poster:${prof.cover!.media_id}`]} />
                ) : (
                  <Image src={cover} alt="" fill sizes="(max-width: 640px) 100vw, 640px" priority />
                )}
              </div>
            ) : null}
            <div className="lp-id">
              {prof.avatar === 'hide' ? null : avatarShown}
              <div className="lp-id-text">
                <NameTag className="lp-name text-[1.25em]/[calc(1.75/1.25)] font-extrabold tracking-tight [text-wrap:balance]">{name}{nameBadge}</NameTag>
                {badgeNote}
                {prof.headline ? <p className="lp-headline mt-0.5 text-[0.9375em]/[calc(1.375/0.9375)]">{prof.headline}</p> : null}
                {prof.location ? (
                  <p className="lp-muted lp-loc mt-1 text-[0.8125em]/[calc(1.25/0.8125)]">
                    <MapPin className="h-[1.1em] w-[1.1em] shrink-0" aria-hidden="true" />
                    <span>{prof.location}</span>
                  </p>
                ) : null}
              </div>
            </div>
            {page.bio.trim() ? <p className="lp-muted mt-3 max-w-sm whitespace-pre-line text-[0.875em]/[calc(1.25/0.875)]">{page.bio}</p> : null}
          </div>
        ) : (
        <div className="lp-head flex w-full flex-col" {...enterAttrs(0)}>
        {avatarShown}
        <NameTag className="lp-name mt-4 text-[1.25em]/[calc(1.75/1.25)] font-extrabold tracking-tight [text-wrap:balance]">{name}{nameBadge}</NameTag>
        {badgeNote}
        {page.bio.trim() ? <p className="lp-muted mt-1.5 max-w-sm whitespace-pre-line text-[0.875em]/[calc(1.25/0.875)]">{page.bio}</p> : null}
        </div>
        )}

        {socials.length && !socialsBottom ? iconRow : null}

        {belowSpot.length ? <div className="lp-spot mt-6 flex w-full flex-col gap-2">{belowSpot.map((b) => draw(b))}</div> : null}

        {tabbed ? (
          <LinkTabs
            links={linksBody.length ? bodyList(linksBody) : tabEmpty('No links yet.')}
            shop={shopBody.length ? bodyList(shopBody, shopLayout) : tabEmpty('The shop is being stocked. Check back soon.')}
            defaultTab={!linksBody.length && shopBody.length ? 'shop' : 'links'}
          />
        ) : (
          <div className="mt-6 w-full">{bodyList(body)}</div>
        )}

        {socials.length && socialsBottom ? <div className="mt-6 w-full">{iconRow}</div> : null}

        {/* Product quick view (public page only: in the editor a tap selects the block). */}
        {!wrapBlock && (shopBody.length || body.some((b) => b.kind === 'product' || b.kind === 'collection')) ? (
          <LinkProductSheet name={name} handle={page.handle} avatar={avatar} />
        ) : null}

        {page.show_latest_posts && latest.length ? (
          <section className="mt-8 w-full">
            <h2 className="lp-align lp-muted pb-3 text-[0.875em]/[calc(1.25/0.875)] font-bold uppercase tracking-wide">Latest posts</h2>
            <div className="flex flex-col gap-2">
              {latest.map((p) => (
                <a
                  key={p.id}
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lp-card lp-lift flex items-center gap-3 px-4 py-3 text-[0.875em]/[calc(1.25/0.875)]"
                >
                  {BRANDS.has(p.provider) ? <BrandIcon provider={p.provider as BrandProvider} mono className="h-4 w-4 shrink-0 opacity-80" /> : null}
                  <span className="line-clamp-2 min-w-0 flex-1">{p.text}</span>
                </a>
              ))}
            </div>
          </section>
        ) : null}

        {bottomSpot.length ? <div className="lp-spot mt-8 flex w-full flex-col gap-2">{bottomSpot.map((b) => draw(b))}</div> : null}
        </>)}

        {page.show_branding ? (
          <>
            <a
              href={SITE_URL}
              target="_blank"
              rel="noopener"
              className="lp-made group mt-10 inline-flex items-center gap-2 px-4 py-2 text-[0.75em]/[calc(1/0.75)] font-bold"
            >
              <SosialBolt className="lp-corner-bolt h-[1.35em] w-auto" />
              <span className="opacity-90 transition group-hover:opacity-100">Made with Sosial</span>
            </a>
            {/* The instance's own contact and policies (lib/instance), each only when set. */}
            {footerLinks(page.handle).length ? (
              <nav
                aria-label="Page information"
                className="mt-3 flex w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[0.68em]/[1.4] font-semibold"
              >
                {footerLinks(page.handle).map((l, i) => (
                  <span key={l.label} className="inline-flex items-center gap-x-2">
                    {i > 0 ? <span aria-hidden="true" className="opacity-40">•</span> : null}
                    <a href={l.href} {...(l.external ? { target: '_blank', rel: 'noopener' } : {})} className="opacity-60 transition hover:opacity-100 hover:underline">
                      {l.label}
                    </a>
                  </span>
                ))}
              </nav>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
