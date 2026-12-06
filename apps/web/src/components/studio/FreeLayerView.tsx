/**
 * FreeLayerView, draws a page's free elements (text, shapes, images) above
 * the template. Rendered INSIDE [data-studio-canvas] with inline styles only,
 * so the PNG export captures it exactly. Mobile twin: src/components/FreeLayerView.tsx.
 */
import { FONT_STACKS, type FontId } from '@/lib/studio/model';
import { shapePath, type FreeElement } from '@/lib/studio/freeLayer';

export function fontStack(font?: string): string {
  return FONT_STACKS[(font ?? 'jakarta') as FontId] ?? FONT_STACKS.jakarta;
}

/** Text styling shared by the renderer and the inline text editor. */
export function freeTextStyle(el: FreeElement, k: number): React.CSSProperties {
  return {
    fontFamily: fontStack(el.font),
    fontSize: (el.size ?? 16) * k,
    fontWeight: el.bold ? 800 : 400,
    fontStyle: el.italic ? 'italic' : 'normal',
    textDecoration: el.underline ? 'underline' : 'none',
    color: el.color ?? '#111111',
    textAlign: el.align ?? 'center',
    lineHeight: el.lineHeight ?? 1.2,
    letterSpacing: (el.spacing ?? 0) * k,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  };
}

export function FreeElementView({ el, k }: { el: FreeElement; k: number }) {
  const w = el.w * k;
  const h = el.h * k;
  const base: React.CSSProperties = {
    position: 'absolute',
    left: el.x * k,
    top: el.y * k,
    width: w,
    transform: el.rotate ? `rotate(${el.rotate}deg)` : undefined,
    transformOrigin: 'center center',
    opacity: el.opacity ?? 1,
    pointerEvents: 'none',
  };
  if (el.kind === 'text') {
    const pad = el.bg ? 6 * k : 0;
    return (
      <div
        data-free-id={el.id}
        style={{
          ...base,
          ...freeTextStyle(el, k),
          ...(el.bg ? { backgroundColor: el.bg, padding: `${pad / 2}px ${pad}px`, borderRadius: (el.radius ?? 6) * k, boxSizing: 'border-box' } : null),
        }}
      >
        {el.text || ' '}
      </div>
    );
  }
  if (el.kind === 'image') {
    return (
      <div data-free-id={el.id} style={{ ...base, height: h, borderRadius: (el.radius ?? 0) * k, overflow: 'hidden' }}>
        {el.uri ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={el.uri}
            alt=""
            draggable={false}
            style={{
              width: '100%', height: '100%', display: 'block',
              objectFit: el.fit ?? 'cover',
              transform: el.flipX ? 'scaleX(-1)' : undefined,
            }}
          />
        ) : (
          <div style={{ width: '100%', height: '100%', backgroundColor: '#E5E7EB' }} />
        )}
      </div>
    );
  }
  const sw = (el.strokeW ?? 0) * k;
  const line = el.shape === 'line';
  return (
    <div data-free-id={el.id} style={{ ...base, height: h }}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block', overflow: 'visible' }}>
        <path
          d={shapePath(el.shape ?? 'rect', w, h, (el.radius ?? 0) * k, sw)}
          fill={line ? 'none' : (el.fill ?? 'none')}
          stroke={el.stroke && sw > 0 ? el.stroke : 'none'}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export default function FreeLayerView({ elements, k }: { elements?: FreeElement[]; k: number }) {
  if (!elements?.length) return null;
  return (
    <div data-free-layer="" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 50 }}>
      {elements.map((el) => (el.hidden ? null : <FreeElementView key={el.id} el={el} k={k} />))}
    </div>
  );
}
