/**
 * The menu folding into its icon dock and back, as one movement: the panel
 * changes shape, every icon travels from its old place to its new one, names
 * fade, and the page slides over. The layout itself changes once (`change`);
 * everything seen moving is a picture of that change played back with
 * transforms, so nothing on the page is laid out again while it moves.
 */
const MS = 340;
const EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
let running: Animation[] = [];
let ghost: HTMLElement | null = null;
let moving: HTMLElement | null = null;

const finish = () => {
  running.forEach((a) => a.cancel());
  running = [];
  ghost?.remove();
  ghost = null;
  moving?.classList.remove('is-folding');
  moving = null;
};

export function foldMotion(side: HTMLElement, change: () => void) {
  finish();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return change();

  const top = document.querySelector<HTMLElement>('.app-top');
  const page = document.querySelector<HTMLElement>('.app-main > .app-width');
  const bg = side.querySelector<HTMLElement>('.side-bg');
  const pill = side.querySelector<HTMLElement>('.side-new-bg');
  const icons = [...side.querySelectorAll<SVGElement>('svg')];
  const heads = top ? [...top.querySelectorAll<HTMLElement>('.app-top-btn')] : [];
  /** A header button is followed by what sits first in it: its picture or icon. */
  const mark = (b: HTMLElement) => (b.firstElementChild ?? b).getBoundingClientRect();

  const panel = side.getBoundingClientRect();
  const round = bg ? getComputedStyle(bg).borderRadius : '0px';
  const wasPill = pill?.getBoundingClientRect();
  const was = icons.map((i) => i.getBoundingClientRect());
  const wasHeads = heads.map(mark);
  const wasPage = page?.getBoundingClientRect().left ?? 0;
  const scrolled = side.querySelector('.side-nav')?.scrollTop ?? 0;

  // The old names and highlights, fading out where they were.
  const old = side.cloneNode(true) as HTMLElement;
  old.removeAttribute('id');
  old.removeAttribute('data-tour');
  old.setAttribute('aria-hidden', 'true');
  old.inert = true;
  old.classList.add('side-ghost');

  change();

  const nowNav = side.querySelector('.side-nav');
  if (nowNav && nowNav.scrollHeight <= nowNav.clientHeight + 1) {
    side.classList.add('is-folding');
    moving = side;
  }

  const now = side.getBoundingClientRect();
  const to = icons.map((i) => i.getBoundingClientRect());
  const toHeads = heads.map(mark);
  const toPage = page?.getBoundingClientRect().left ?? 0;

  const play = (el: Element | null | undefined, frames: Keyframe[], more?: KeyframeAnimationOptions) => {
    if (el) running.push(el.animate(frames, { duration: MS, easing: EASE, fill: 'backwards', ...more }));
  };

  play(bg, [
    { left: `${panel.left - now.left}px`, top: `${panel.top - now.top}px`, width: `${panel.width}px`, height: `${panel.height}px`, borderRadius: round },
    { left: '0px', top: '0px', width: `${now.width}px`, height: `${now.height}px`, borderRadius: bg ? getComputedStyle(bg).borderRadius : '0px' },
  ]);
  // The yellow button changes shape too, instead of one fading into another.
  const toPill = pill?.getBoundingClientRect();
  if (wasPill && toPill)
    play(pill, [
      { left: `${wasPill.left - toPill.left}px`, top: `${wasPill.top - toPill.top}px`, width: `${wasPill.width}px`, height: `${wasPill.height}px` },
      { left: '0px', top: '0px', width: `${toPill.width}px`, height: `${toPill.height}px` },
    ]);
  // Names and highlights never show outside the moving panel.
  const cut = (box: DOMRect, inner: DOMRect, r: string) =>
    `inset(${inner.top - box.top}px ${box.right - inner.right}px ${box.bottom - inner.bottom}px ${inner.left - box.left}px round ${r})`;
  const opening = side.dataset.mini === 'false';
  if (opening) play(side, [{ clipPath: cut(now, panel, '24px') }, { clipPath: cut(now, now, '0px') }]);
  icons.forEach((icon, n) => {
    const a = was[n];
    const b = to[n];
    if (!a.width || !b.width) return;
    const x = a.left + a.width / 2 - b.left - b.width / 2;
    const y = a.top + a.height / 2 - b.top - b.height / 2;
    play(icon, [{ transform: `translate(${x}px, ${y}px) scale(${a.width / b.width})` }, { transform: 'none' }]);
  });
  heads.forEach((h, n) => play(h, [{ transform: `translate(${wasHeads[n].left - toHeads[n].left}px, ${wasHeads[n].top - toHeads[n].top}px)` }, { transform: 'none' }]));
  if (page && wasPage !== toPage) play(page, [{ transform: `translateX(${wasPage - toPage}px)` }, { transform: 'none' }]);

  if (opening) {
    const names = [...side.querySelectorAll('.side-text, .side-title'), ...(top?.querySelectorAll('.side-text') ?? [])];
    names.forEach((n) => play(n, [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, delay: 90, easing: 'ease-out' }));
  }
  if (bg) running[0].onfinish = () => {
    side.classList.remove('is-folding');
    if (moving === side) moving = null;
  };

  side.after(old);
  ghost = old;
  const nav = old.querySelector('.side-nav');
  if (nav) nav.scrollTop = scrolled;
  if (!opening) play(old, [{ clipPath: cut(panel, panel, '0px') }, { clipPath: cut(panel, now, '24px') }]);
  const fade = old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' });
  running.push(fade);
  fade.onfinish = () => {
    old.remove();
    if (ghost === old) ghost = null;
  };
}
