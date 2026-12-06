import { BRAND_PATHS, GLYPH_TRANSFORMS, type BrandProvider } from '@/components/BrandIcon';
import { PROVIDER_META } from '@/lib/providers';
import { readFile } from 'node:fs/promises';
import { SITE_URL } from '@/lib/instance';
import { join } from 'node:path';

/**
 * Shared pieces for the link previews (opengraph-image routes): the brand
 * palette, the Plus Jakarta Sans loader, image fetching and the channel logo
 * strip. Satori quirks to remember: every element with more than one child
 * needs display:flex, and it only decodes PNG / JPEG.
 */

export const OG_SIZE = { width: 1200, height: 630 };
export const INK = '#1C1A14';
export const MUTED = '#6B655A';
export const ACCENT = '#FFC62E';

/** Plus Jakarta Sans from Google Fonts (TTF, which satori reads); null falls back to the default face. */
async function jakarta(weight: 500 | 800, text: string): Promise<ArrayBuffer | null> {
  try {
    const css = await (
      await fetch(`https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@${weight}&text=${encodeURIComponent(text)}`)
    ).text();
    const url = css.match(/src: url\((.+?)\) format\('(opentype|truetype)'\)/)?.[1];
    if (!url) return null;
    return await (await fetch(url)).arrayBuffer();
  } catch {
    return null;
  }
}

/** Both weights, subset to the text the card prints, ready for ImageResponse's `fonts`. */
export async function ogFonts(boldText: string, regularText: string) {
  const [bold, regular] = await Promise.all([jakarta(800, boldText), jakarta(500, regularText)]);
  return [
    ...(bold ? [{ name: 'Jakarta', data: bold, weight: 800 as const, style: 'normal' as const }] : []),
    ...(regular ? [{ name: 'Jakarta', data: regular, weight: 500 as const, style: 'normal' as const }] : []),
  ];
}

/** Any PNG/JPEG by URL; null on failure or a format satori can't decode (WebP, AVIF). */
export async function ogImage(url: string | null | undefined): Promise<ArrayBuffer | null> {
  if (!url) return null;
  try {
    const r = await fetch(url);
    const type = r.headers.get('content-type') ?? '';
    if (!r.ok || !/image\/(png|jpe?g)/.test(type)) return null;
    return await r.arrayBuffer();
  } catch {
    return null;
  }
}

/** A file from public/, fetched from the deployed site (matches what the card will link to). */
export async function ogPublic(file: string): Promise<ArrayBuffer | null> {
  return ogImage(new URL(`/${file}`, SITE_URL).toString());
}

/** ⚡ logo + wordmark, the top-left of every card. */
export function OgBrand({ bolt, size = 38 }: { bolt: ArrayBuffer | null; size?: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(size * 0.37) }}>
      {bolt ? (
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
        <img src={bolt as unknown as string} width={Math.round(size * 0.87)} height={Math.round(size * 1.16)} />
      ) : null}
      <div style={{ fontSize: size, fontWeight: 800, letterSpacing: -1 }}>Sosial</div>
    </div>
  );
}

/** Channel logo discs, overlapping, with a "+N" bubble for the rest. */
export function OgChannels({ shown, total, disc = 50 }: { shown: BrandProvider[]; total: number; disc?: number }) {
  const glyph = Math.round(disc * 0.48);
  return (
    <div style={{ display: 'flex', alignItems: 'center' }}>
      {shown.map((p, i) => (
        <div
          key={p}
          style={{
            width: disc,
            height: disc,
            marginLeft: i ? -8 : 0,
            borderRadius: disc / 2,
            border: '3px solid #FFFFFF',
            background: (PROVIDER_META as Record<string, { color: string }>)[p]?.color ?? INK,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="#FFFFFF">
            {GLYPH_TRANSFORMS[p] ? (
              <g transform={GLYPH_TRANSFORMS[p]}>
                <path d={BRAND_PATHS[p]} />
              </g>
            ) : (
              <path d={BRAND_PATHS[p]} />
            )}
          </svg>
        </div>
      ))}
      {total > shown.length ? (
        <div
          style={{
            height: disc,
            marginLeft: -8,
            padding: '0 16px',
            borderRadius: disc / 2,
            border: '3px solid #FFFFFF',
            background: '#F1EEE6',
            display: 'flex',
            alignItems: 'center',
            fontSize: Math.round(disc * 0.4),
            fontWeight: 800,
          }}
        >
          +{total - shown.length}
        </div>
      ) : null}
    </div>
  );
}

/** OpenBot's eyes, same points as components/SourceMarks (openbot.run/brand, viewBox 240). */
const OPENBOT_EYE_L =
  '43.55 93.61 64.69 81.41 36.48 108.04 79.67 83.11 35.93 122.88 91.58 90.74 38.9 132.69 97.66 98.76 42.44 138.88 100.43 105.4 46.9 143.83 101.97 112.04 55.08 149.51 101.83 122.52 73.01 152.43 94.14 140.23';
const OPENBOT_EYE_R =
  '145.65 93.61 166.79 81.41 140.83 101.52 175.58 81.46 138.3 109.53 183.18 83.63 137.55 117.43 189.67 87.33 139.67 129.39 197.88 95.78 142.92 136.32 201.52 102.48 149.03 143.86 204.07 112.08 159.14 150.37 203.51 124.75 169.28 152.61 199.82 134.98';

/** AI assistant marks for the cards, copied from components/SourceMarks (a client module, so not importable here). */
const OG_AI_MARKS: Record<string, React.ReactNode> = {
  chatgpt: (
    <svg width="100%" height="100%" viewBox="0 0 24 24" fill="#0A0A0A" fillRule="evenodd">
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 0 0-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 0 1 .476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 0 1 4.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 0 1-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 0 0 5.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0 0 10.205 0a5.947 5.947 0 0 0-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 0 0 4.162 1.713z" />
    </svg>
  ),
  claude: (
    <svg width="100%" height="100%" viewBox="0 0 24 24" fill="#D97757">
      <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
    </svg>
  ),
  gemini: (
    <svg width="100%" height="100%" viewBox="0 0 296 298">
      <mask id="gem-a" width="296" height="298" x="0" y="0" maskUnits="userSpaceOnUse" style={{ maskType: 'alpha' }}>
        <path fill="#3186FF" d="M141.201 4.886c2.282-6.17 11.042-6.071 13.184.148l5.985 17.37a184.004 184.004 0 0 0 111.257 113.049l19.304 6.997c6.143 2.227 6.156 10.91.02 13.155l-19.35 7.082a184.001 184.001 0 0 0-109.495 109.385l-7.573 20.629c-2.241 6.105-10.869 6.121-13.133.025l-7.908-21.296a184 184 0 0 0-109.02-108.658l-19.698-7.239c-6.102-2.243-6.118-10.867-.025-13.132l20.083-7.467A183.998 183.998 0 0 0 133.291 26.28l7.91-21.394Z" />
      </mask>
      <g mask="url(#gem-a)">
        <g filter="url(#gem-b)"><ellipse cx="163" cy="149" fill="#3689FF" rx="196" ry="159" /></g>
        <g filter="url(#gem-c)"><ellipse cx="33.5" cy="142.5" fill="#F6C013" rx="68.5" ry="72.5" /></g>
        <g filter="url(#gem-d)"><ellipse cx="19.5" cy="148.5" fill="#F6C013" rx="68.5" ry="72.5" /></g>
        <g filter="url(#gem-e)"><path fill="#FA4340" d="M194 10.5C172 82.5 65.5 134.333 22.5 135L144-66l50 76.5Z" /></g>
        <g filter="url(#gem-f)"><path fill="#FA4340" d="M190.5-12.5C168.5 59.5 62 111.333 19 112L140.5-89l50 76.5Z" /></g>
        <g filter="url(#gem-g)"><path fill="#14BB69" d="M194.5 279.5C172.5 207.5 66 155.667 23 155l121.5 201 50-76.5Z" /></g>
        <g filter="url(#gem-h)"><path fill="#14BB69" d="M196.5 320.5C174.5 248.5 68 196.667 25 196l121.5 201 50-76.5Z" /></g>
      </g>
      <defs>
        <filter id="gem-b" width="464" height="390" x="-69" y="-46" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="18" /></filter>
        <filter id="gem-c" width="265" height="273" x="-99" y="6" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
        <filter id="gem-d" width="265" height="273" x="-113" y="12" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
        <filter id="gem-e" width="299.5" height="329" x="-41.5" y="-130" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
        <filter id="gem-f" width="299.5" height="329" x="-45" y="-153" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
        <filter id="gem-g" width="299.5" height="329" x="-41" y="91" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
        <filter id="gem-h" width="299.5" height="329" x="-39" y="132" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="32" /></filter>
      </defs>
    </svg>
  ),
  grok: (
    <svg width="100%" height="100%" viewBox="0 0 115.22 115.22">
      <circle cx="57.61" cy="57.61" r="57.61" fill="#0a0a0a" />
      <path fill="#fff" d="M95.6,39.29l.7.26.68.13.6.03.57-.05.52-.16.5-.23.42-.31.39-.44.31-.52.16-.31.1-.37.18-.83.03-.65-.03-.5-.08-.81-.18-.81-.26-.81-.31-.78-.37-.76-.81-1.51-1.25-2.22-.86-1.44-1.38-2.11-.97-1.38-1.49-2.01-1.04-1.28-1.59-1.88-.57-.6-.6-.6-.5-.39-.94-.7-.84-.52-.44-.26-.47-.21-.26-.13-.81-.31-.63-.21-.44-.1-.78-.13-.7-.05-.63.03-.57.1-.5.18-.44.23-.39.31-.29.39-.1.18-.13.31-.1.55-.03.42.05.44.13.63.16.44.1.26.34.65.39.65.47.65.52.6,1.07,1.25,1.54,1.93,1.02,1.33,1.44,2.03.94,1.41,1.33,2.17.86,1.46,1.2,2.24.42.76.47.73.52.7.57.7.68.65.68.57.5.34.52.31.7.34ZM74.41,49.89l.47-.83.34-.81.18-.65.1-.65.08-.89-.08-.97-.16-.89-.26-.83-.37-.78-.42-.76-1.36-2.17-.94-1.44-1.38-2.14-.97-1.38-1.41-2.06-.97-1.33-1.46-1.98-.97-1.3-.5-.63-.57-.57-.68-.52-.76-.47-.31-.16-.57-.23-.86-.29-.65-.16-.68-.08-.94-.05-.6.05-.37.03-.89.18-.84.23-.78.34-.7.42-.65.47-.63.55-.52.65-.5.73-.21.42-.23.6-.21.83-.03.23-.05.47-.03.5.1.86.26,1.02.21.52.39.7.44.65,1.44,1.96.97,1.33,1.41,2.03.97,1.38,1.41,2.09.94,1.41,1.41,2.17.91,1.44.47.7.55.68.65.63.73.55.81.47.52.23.78.29,1.12.23.5.05h.5l.94-.05.86-.16.81-.29.76-.34.7-.42.63-.52.6-.6.52-.7Z" />
    </svg>
  ),
  muse: (
    <svg width="100%" height="100%" viewBox="0 0 100 100" fill="none">
      <defs>
        <linearGradient id="sosial-muse-grad" x1="133.245" y1="109.046" x2="24.9203" y2="-12.5565" gradientUnits="userSpaceOnUse">
          <stop offset="0.254808" stopColor="#0082FB" />
          <stop offset="0.697115" stopColor="#0064E0" />
          <stop offset="1" stopColor="#0040DC" />
        </linearGradient>
      </defs>
      <path fill="url(#sosial-muse-grad)" d="M24.6257 16.1214C28.2365 16.1214 30.8187 18.9408 30.8187 23.3643C30.8185 27.7868 30.1055 31.7765 28.9225 40.2466C28.0743 46.1813 26.62 55.2418 26.0132 59.0088C27.1782 56.7815 29.9074 51.5757 30.3914 50.5982C36.1081 39.061 42.0657 28.7544 43.7826 26.0254C46.0594 22.382 48.062 20.9229 51.1597 20.9229C52.7685 20.923 54.6826 21.7357 55.6315 22.819C56.9178 24.2895 57.1859 26.6602 57.1411 29.244C57.0738 33.2073 56.5599 39.5264 55.8553 46.5698C55.5416 49.7057 54.9365 56.1066 54.5288 60.4004C58.1883 53.8532 64.9609 41.8109 67.6921 37.6058C70.0727 33.9402 72.466 31.5797 75.6836 31.5796C78.4595 31.5796 81.8809 33.5416 81.6772 38.7573C81.3774 46.4556 80.2673 63.2232 79.7607 70.7479C83.1662 65.7913 87.6377 58.4543 89.3148 55.6966C91.0104 52.908 92.75 50.6542 95.3898 50.5778C98.0987 50.4995 99.913 52.341 99.9959 55.1839C100.078 58.0277 98.3835 61.2256 96.1344 64.856C93.6937 68.7957 90.9621 73.0123 87.6383 76.9491C84.3148 80.8856 81.2604 83.8782 76.5991 83.8786C72.4243 83.8786 69.4869 81.1043 69.283 76.0254C69.1768 73.364 69.6804 67.6405 70.0602 63.1673C70.5 57.9875 71.0315 52.9861 71.403 49.6786C67.7337 56.3979 60.0101 70.4676 56.5348 75.9603C53.1343 81.3339 51.4774 83.2269 47.8882 83.2275C44.2977 83.2275 42.7226 80.6416 42.6717 76.7497C42.6142 72.5285 45.7852 47.1821 46.8587 38.737C45.1183 42.4616 40.839 51.6056 38.1551 57.0435C35.5587 62.3055 31.204 71.3978 28.0436 76.6357C25.7668 80.4094 23.2092 83.2273 19.4173 83.2275C15.6252 83.2275 13.4847 80.6784 13.4847 76.5788C13.4847 72.4794 14.6716 65.6492 15.9465 57.1777C16.5839 53.0781 17.3108 48.6133 18.1315 43.8761C18.7324 40.448 19.7764 34.4169 20.4183 30.7129C17.502 35.2539 12.2536 43.4278 10.6567 45.8903C8.88113 48.6291 7.28747 50.626 4.64681 50.6266C1.7329 50.6266 0.000532901 48.3522 0 45.7113C0 43.0703 1.34323 41.0344 3.52376 37.4512C6.32403 32.8465 11.3578 26.57 14.1154 23.2747C17.3656 19.3912 20.6139 16.1219 24.6257 16.1214Z" />
    </svg>
  ),
  openbot: (
    <svg width="100%" height="100%" viewBox="0 0 240 240">
      <rect width="240" height="240" rx="50" fill="#D6ADF2" />
      <g fill="none" stroke="#040007" strokeWidth="9.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points={OPENBOT_EYE_L} />
        <polyline points={OPENBOT_EYE_R} />
      </g>
    </svg>
  ),
};

export type OgAi = 'chatgpt' | 'claude' | 'gemini' | 'grok' | 'muse' | 'hermes' | 'openbot';

/** The Hermes Agent logo is a detailed file in public/marks, read from disk as an SVG data URI (satori draws those). */
export async function ogHermesMark(): Promise<string | null> {
  try {
    const svg = await readFile(join(process.cwd(), 'public', 'marks', 'hermes-agent.svg'));
    return `data:image/svg+xml;base64,${svg.toString('base64')}`;
  } catch {
    return null;
  }
}

/** AI assistant logos on white discs, overlapping like OgChannels, with a "+N" bubble. */
export function OgAiMarks({ shown, more = 0, disc = 50, hermes = null }: { shown: OgAi[]; more?: number; disc?: number; hermes?: string | null }) {
  const mark = Math.round(disc * 0.56);
  return (
    <div style={{ display: 'flex', alignItems: 'center' }}>
      {shown.map((id, i) => (
        <div
          key={id}
          style={{
            width: disc,
            height: disc,
            marginLeft: i ? -8 : 0,
            borderRadius: disc / 2,
            border: '3px solid #FFFFFF',
            background: id === 'grok' ? '#0A0A0A' : '#F4F1EA',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div style={{ width: id === 'grok' ? disc - 6 : mark, height: id === 'grok' ? disc - 6 : mark, display: 'flex' }}>
            {id === 'hermes' ? (
              // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
              hermes ? <img src={hermes} width={mark} height={mark} /> : null
            ) : (
              OG_AI_MARKS[id]
            )}
          </div>
        </div>
      ))}
      {more > 0 ? (
        <div
          style={{
            height: disc,
            marginLeft: -8,
            padding: '0 16px',
            borderRadius: disc / 2,
            border: '3px solid #FFFFFF',
            background: '#F1EEE6',
            display: 'flex',
            alignItems: 'center',
            fontSize: Math.round(disc * 0.4),
            fontWeight: 800,
          }}
        >
          +{more}
        </div>
      ) : null}
    </div>
  );
}

/** One AI mark at a given size (Hermes needs ogHermesMark's data URI). */
export function OgAiMark({ id, size, hermes = null }: { id: OgAi; size: number; hermes?: string | null }) {
  if (id === 'hermes') {
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return hermes ? <img src={hermes} width={size} height={size} /> : null;
  }
  return <div style={{ width: size, height: size, display: 'flex' }}>{OG_AI_MARKS[id]}</div>;
}

/** One channel's glyph, white, for a disc in the channel's colour. */
export function OgChannelGlyph({ p, size }: { p: BrandProvider; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="#FFFFFF">
      {GLYPH_TRANSFORMS[p] ? (
        <g transform={GLYPH_TRANSFORMS[p]}>
          <path d={BRAND_PATHS[p]} />
        </g>
      ) : (
        <path d={BRAND_PATHS[p]} />
      )}
    </svg>
  );
}

/** A channel's brand colour, ink when it has none. */
export function ogChannelColor(p: BrandProvider): string {
  return (PROVIDER_META as Record<string, { color: string }>)[p]?.color ?? INK;
}
