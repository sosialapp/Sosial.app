/**
 * Browser helpers for the moving backgrounds (LinkMotionBackground,
 * LinkLiquidBackground).
 *
 * watchTilt: which way the visitor tilts: the phone's gyro, or the mouse on desktop.
 *
 * Gyro readings are relative to how the visitor holds the phone and slowly
 * re-centre. iOS shows its tilt permission prompt only from a tap (a scroll
 * doesn't count), so until then there is no tilt (the backgrounds keep moving
 * on their own); see askTiltPermission. Inside the editor's phone frame
 * (compact) only the mouse counts.
 */

type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<'granted' | 'denied'> };

const clamp = (v: number) => Math.min(1, Math.max(-1, v));

/** Fired on window while iOS needs a tap to allow tilt (detail: the function that asks), and once it's settled (detail: null). LinkTiltPrompt shows a button meanwhile. */
export const TILT_ASK_EVENT = 'lp-tilt-ask';

/**
 * Hold the live backgrounds still while a dialog covers the page (the QR
 * wheel, a product sheet): they're blurred out of view, and re-blurring a
 * canvas that changes every frame is what made weaker laptops stutter.
 * Returns the release; holds stack, so two dialogs need two releases.
 */
export function holdBackground(): () => void {
  const html = document.documentElement;
  const n = Number(html.dataset.lpHold ?? 0) + 1;
  html.dataset.lpHold = String(n);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = Number(html.dataset.lpHold ?? 1) - 1;
    if (left > 0) html.dataset.lpHold = String(left);
    else delete html.dataset.lpHold;
  };
}
export const backgroundHeld = () => typeof document !== 'undefined' && !!document.documentElement.dataset.lpHold;

/** How long after the last scroll the live backgrounds stay still, ms. */
export const SCROLL_REST_MS = 160;
let lastScroll = -Infinity;
let watchingScroll = false;
/**
 * Whether the page (or the editor's phone frame) is scrolling right now. The
 * live backgrounds are fixed behind the page, so while it scrolls they hold
 * their frame: the GPU then only moves the page, which kept fast scrolls from
 * smearing buttons or flashing grey on weaker laptops and phones. They pick up
 * again a moment after the scroll stops; the currents are slow enough that the
 * pause doesn't show.
 */
export function scrollBusy(): boolean {
  if (typeof document === 'undefined') return false;
  if (!watchingScroll) {
    watchingScroll = true;
    // Capture: also hears scrolls inside elements (the editor's frame), which don't bubble.
    document.addEventListener('scroll', () => { lastScroll = performance.now(); }, { capture: true, passive: true });
  }
  return performance.now() - lastScroll < SCROLL_REST_MS;
}
/** The latest of those (the prompt may load after it was sent). */
export const tiltAskNow = (): (() => void) | null => (globalThis as { __lpTiltAsk?: (() => void) | null }).__lpTiltAsk ?? null;

/** What askTiltPermission needs from the browser (injected, so it can be tested). */
export interface TiltPermissionEnv {
  /** DeviceOrientationEvent.requestPermission. */
  request: () => Promise<'granted' | 'denied'>;
  on: (type: string, fn: (e: Event) => void) => void;
  off: (type: string, fn: (e: Event) => void) => void;
  /** Tilt is allowed: start listening. */
  granted: () => void;
  /** A tap is needed (the asking function), or not any more (null). */
  needTap: (ask: (() => void) | null) => void;
}

/**
 * Get permission to read the tilt sensor (iOS 13+). Asks once straight
 * away (Safari answers at once if the visitor already allowed it), else
 * waits for a real tap: a click, or a touch that ends where it started (a
 * scroll isn't a tap, and iOS refuses a request made from one). A refused
 * request without a tap is retried on the next tap; only the visitor's own
 * answer ends the asking. Returns a function that stops waiting.
 */
export function askTiltPermission(env: TiltPermissionEnv): () => void {
  let state: 'waiting' | 'asking' | 'done' = 'waiting';
  let start: { x: number; y: number } | null = null;
  const settle = () => {
    state = 'done';
    disarm();
    env.needTap(null);
  };
  const ask = () => {
    if (state !== 'waiting') return;
    state = 'asking';
    env
      .request()
      .then((answer) => {
        if (state !== 'asking') return;
        if (answer === 'granted') env.granted();
        settle();
      })
      // Refused without asking the visitor (no tap behind it): wait for the next tap.
      .catch(() => {
        if (state === 'asking') state = 'waiting';
      });
  };
  const onStart = (e: Event) => {
    const t = (e as TouchEvent).touches?.[0];
    start = t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onEnd = (e: Event) => {
    const t = (e as TouchEvent).changedTouches?.[0];
    if (start && t && Math.hypot(t.clientX - start.x, t.clientY - start.y) < 10) ask();
    start = null;
  };
  const arm = () => {
    if (state === 'done') return;
    env.on('click', ask);
    env.on('touchstart', onStart);
    env.on('touchend', onEnd);
    env.needTap(ask);
  };
  const disarm = () => {
    env.off('click', ask);
    env.off('touchstart', onStart);
    env.off('touchend', onEnd);
  };
  // First try without a tap: granted already (this visit), or not yet.
  state = 'asking';
  env
    .request()
    .then((answer) => {
      if (state !== 'asking') return;
      if (answer === 'granted') {
        env.granted();
        settle();
      } else {
        state = 'waiting';
        arm();
      }
    })
    .catch(() => {
      if (state !== 'asking') return;
      state = 'waiting';
      arm();
    });
  return () => {
    if (state === 'done') return;
    state = 'done';
    disarm();
    env.needTap(null);
  };
}

/** Calls onTilt(nx, ny) with each in -1..1; returns a function that stops listening. */
export function watchTilt(onTilt: (nx: number, ny: number) => void, { compact, area }: { compact: boolean; area: HTMLElement | Window }): () => void {
  // Mouse (fine pointers only; a finger dragging the page isn't a tilt).
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const r = compact ? (area as HTMLElement).getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    onTilt(clamp(((e.clientX - r.left) / r.width) * 2 - 1), clamp(((e.clientY - r.top) / r.height) * 2 - 1));
  };
  const onLeave = () => onTilt(0, 0);
  area.addEventListener('pointermove', onMove as EventListener);
  if (compact) area.addEventListener('pointerleave', onLeave);

  // Gyro: relative to how the visitor holds the phone, slowly re-centring.
  let base: { b: number; g: number } | null = null;
  const onOrient = (e: DeviceOrientationEvent) => {
    if (e.beta == null || e.gamma == null) return;
    const angle = screen.orientation?.angle ?? 0;
    const [g, b] = angle === 90 ? [e.beta, -e.gamma] : angle === 270 || angle === -90 ? [-e.beta, e.gamma] : [e.gamma, e.beta];
    if (!base) base = { b, g };
    base.b += (b - base.b) * 0.01;
    base.g += (g - base.g) * 0.01;
    onTilt(clamp((g - base.g) / 25), clamp((b - base.b) / 25));
  };
  const Orientation = (typeof DeviceOrientationEvent !== 'undefined' ? DeviceOrientationEvent : null) as OrientationCtor | null;
  let stopAsking = () => {};
  if (!compact && Orientation) {
    const request = Orientation.requestPermission?.bind(Orientation);
    if (request) {
      // iOS (Chrome has requestPermission too and grants it straight away).
      stopAsking = askTiltPermission({
        request,
        on: (type, fn) => addEventListener(type, fn, { capture: true, passive: true }),
        off: (type, fn) => removeEventListener(type, fn, { capture: true }),
        granted: () => addEventListener('deviceorientation', onOrient),
        needTap: (ask) => {
          (globalThis as { __lpTiltAsk?: (() => void) | null }).__lpTiltAsk = ask;
          dispatchEvent(new CustomEvent(TILT_ASK_EVENT, { detail: ask }));
        },
      });
    } else {
      addEventListener('deviceorientation', onOrient);
    }
  }

  return () => {
    stopAsking();
    area.removeEventListener('pointermove', onMove as EventListener);
    if (compact) area.removeEventListener('pointerleave', onLeave);
    removeEventListener('deviceorientation', onOrient);
  };
}

/** The editor's phone frame a page scrolls in (the nearest scrolling ancestor), or null. */
export function scrollFrame(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return null;
}

/**
 * A phone that should be spared continuous animation: 2 GB of memory or
 * less, or data saver on. Moving backgrounds show their still frame there,
 * which also spares glass buttons from re-blurring a moving picture every
 * frame. (Device memory is reported by Chromium browsers only; others count
 * as capable.)
 */
export function lowPower(): boolean {
  if (typeof navigator === 'undefined') return false;
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  return !!n.connection?.saveData || (typeof n.deviceMemory === 'number' && n.deviceMemory <= 2);
}
