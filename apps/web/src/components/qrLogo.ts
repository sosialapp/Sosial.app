import { BRAND_PATHS, GLYPH_TRANSFORMS, brandColor, glyphInk, type BrandProvider } from '@/components/BrandIcon';
import { BRANDS } from '@/components/linkBlocks/views';
import type { QrItem } from '@/lib/linkQr';

/**
 * The QR code's centre logo (QrLook.logo) as SVG markup in a 24×24 box: a
 * rounded tile with the link's mark. Brands get their own colour and glyph,
 * the page gets the Sosial bolt on no tile (when the page shows Sosial branding), and
 * plain links a link mark in the code's colour. Markup, not JSX, so the same
 * drawing goes on screen and into the saved PNG. Only our own constant paths
 * and #rrggbb colours go into it.
 */

const BOLT = 'M210.01 2.23A9.20 9.20 0 0 1 224.09 13.60L150.33 148.91A1.30 1.30 0 0 0 151.47 150.83L244.93 150.83A15.67 15.67 0 0 1 255.53 178.05L52.78 364.13A10.47 10.47 0 0 1 36.42 351.55L113.47 204.49A1.89 1.89 0 0 0 111.79 201.72L12.81 201.72A12.81 12.81 0 0 1 4.45 179.20Z';

/** The slice's brand, when it has a mark we can draw. */
export function qrBrand(item: QrItem): BrandProvider | null {
  return item.brand && BRANDS.has(item.brand) ? (item.brand as BrandProvider) : null;
}

export function qrLogoMarkup(item: QrItem, codeInk: string, branded: boolean): string {
  const brand = qrBrand(item);
  if (brand) {
    const t = GLYPH_TRANSFORMS[brand];
    const glyph = `<path d="${BRAND_PATHS[brand]}"/>`;
    return `<rect width="24" height="24" rx="6.5" fill="${brandColor(brand)}"/><g transform="translate(4.5 4.5) scale(0.625)" fill="${glyphInk(brand)}">${t ? `<g transform="${t}">${glyph}</g>` : glyph}</g>`;
  }
  if (item.id === 'page' && branded) {
    // The bolt alone on the white, filling the box, with a thin dark edge so the yellow holds on white.
    const k = 22 / 366.89;
    return `<path d="${BOLT}" fill="#FDCB04" stroke="#3A2E00" stroke-width="${0.5 / k}" stroke-linejoin="round" transform="translate(${(24 - 260.6 * k) / 2} 1) scale(${k})"/>`;
  }
  return `<rect width="24" height="24" rx="6.5" fill="${codeInk}"/><g fill="none" stroke="#FFFFFF" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" transform="translate(4 4) scale(0.6667)"><path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/></g>`;
}

/** Where the logo sits in the code's n×n box: inside the cleared hole, a module of white round it. */
export function qrLogoBox(n: number, hole: number): { x: number; s: number } {
  const s = hole - 1;
  return { x: (n - s) / 2, s };
}

/** The whole code as a standalone SVG (white, 4-module quiet zone), for Save QR. */
export function qrSvg(d: string, n: number, ink: string, logo: string | null, hole: number): string {
  const q = 4;
  const box = qrLogoBox(n, hole);
  const mark = logo && hole ? `<g transform="translate(${box.x} ${box.x}) scale(${box.s / 24})">${logo}</g>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-q} ${-q} ${n + 2 * q} ${n + 2 * q}"><rect x="${-q}" y="${-q}" width="${n + 2 * q}" height="${n + 2 * q}" fill="#FFFFFF"/><path d="${d}" fill="${ink}" fill-rule="evenodd"/>${mark}</svg>`;
}
