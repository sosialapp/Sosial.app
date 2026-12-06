import type { CSSProperties } from 'react';
import './linkPage.css';
import { resolveLook } from '@/lib/linkPage';
import { resolveLayout } from '@/lib/linkLayout';
import type { TemplateDoc } from '@/lib/linkTemplates';

/**
 * A small drawing of a template (lib/linkTemplates): the page's own
 * stylesheet with the template's variables, so what you see is what you
 * get, with stand-in shapes for the picture, the name and the blocks.
 * Everything is sized against the card's width (cqw), so it reads the same
 * in the editor's narrow grid and the gallery's wide one. No hooks: renders
 * on the server (the public gallery) and in the editor.
 */
export default function LinkTemplatePreview({ doc, className = '' }: { doc: TemplateDoc; className?: string }) {
  const l = resolveLook(doc.theme, doc.appearance);
  const grid = resolveLayout(doc.layout).mode === 'grid';
  const side = doc.header === 'side';
  const bar = (w: string, o = 1) => <span className="block h-[3.5cqw] rounded-full" style={{ width: w, background: l.fg, opacity: o }} />;
  return (
    <span aria-hidden="true" className={`block w-full [container-type:inline-size] ${className}`}>
      <span
        className="lp-root flex aspect-[3/4] w-full flex-col items-center gap-[5cqw] overflow-hidden px-[8cqw] pt-[9cqw]"
        style={{ ...(l.vars as CSSProperties), background: l.bgImageId || l.bgVideoId ? l.bgColor : l.background }}
      >
        <span className={`flex w-full items-center gap-[4cqw] ${side ? 'flex-row' : 'flex-col'}`}>
          <span className="block h-[20cqw] w-[20cqw] shrink-0 rounded-full" style={{ background: l.btnBg === 'transparent' ? l.fg : l.btnBg, opacity: 0.9 }} />
          <span className={`flex flex-col gap-[2.5cqw] ${side ? 'items-start' : 'items-center'}`}>
            {bar('34cqw', 0.9)}
            {bar('22cqw', 0.45)}
          </span>
        </span>
        {grid ? (
          <span className="grid w-full grid-cols-2 gap-[3.5cqw]">
            <span className="lp-btn block h-[17cqw] !min-h-0" />
            <span className="lp-card row-span-2 block" />
            <span className="lp-btn block h-[17cqw] !min-h-0" />
            <span className="lp-card col-span-2 block h-[13cqw]" />
          </span>
        ) : (
          <span className="flex w-full flex-col gap-[3.5cqw]">
            <span className="lp-btn block h-[14cqw] !min-h-0" />
            <span className="lp-btn block h-[14cqw] !min-h-0" />
            <span className="lp-card block h-[14cqw]" />
          </span>
        )}
      </span>
    </span>
  );
}
