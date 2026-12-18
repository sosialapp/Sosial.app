import { GridPulse } from '@/components/ui/grid-pulse';
import { HIVE_LOGOS_WEIGHTED } from '@/components/site/hiveLogos';

/** The channels' and connected tools' marks, riding inside the lit cells (big networks most often). */
const LOGO_PATHS = HIVE_LOGOS_WEIGHTED;

/**
 * The landing hero's background: an interactive honeycomb whose hexagons light up in
 * colour under the pointer, many carrying a channel's or a connected tool's logo. One definition for
 * the landing page and every page hero, so they always match. Place it first
 * inside a `relative overflow-clip` box, put the content in a `relative z-[2]`
 * layer, and mark its text with `data-grid-avoid` so the light stays off it.
 */
export default function HeroGrid({ cell = 50, className }: { cell?: number; className?: string } = {}) {
  return <GridPulse shape="hex" cell={cell} logos={LOGO_PATHS} logoChance={0.3} ambient={10} className={className} />;
}

/**
 * The same grid as a band behind the top of a page that has no hero box of
 * its own (articles, legal pages): drop it as the first child of a
 * `relative` wrapper that spans the full width, and keep the page content in
 * a `relative z-[2]` layer. It fades out downward so body text stays clean.
 */
export function HeroGridBand({ height = 460 }: { height?: number }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 overflow-clip [mask-image:linear-gradient(to_bottom,black_55%,transparent)]"
      style={{ height }}
    >
      <HeroGrid />
    </div>
  );
}
