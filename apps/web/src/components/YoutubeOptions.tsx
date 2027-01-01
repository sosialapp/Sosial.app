'use client';

import type { ReactNode } from 'react';
import SegmentedPills from '@/components/ui/segmented-pills';
import { useT } from '@/lib/i18n/client';
import { youtubePostMessages } from '@/lib/i18n/youtubePost';
import { cleanTitle, firstLine, YT_PRIVACY, YT_TITLE_MAX, type YoutubeChoice } from '@/lib/youtubePost';

/** A label and its control. Side by side, or the control below when the space is too narrow for it. */
function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  const cls = 'w-[88px] shrink-0 pt-2 text-xs font-medium text-muted sm:pt-[7px]';
  return (
    <div className="flex flex-wrap items-start gap-x-3">
      {htmlFor ? <label htmlFor={htmlFor} className={cls}>{label}</label> : <span className={cls}>{label}</span>}
      <div className="min-w-[240px] flex-1 py-0.5">{children}</div>
    </div>
  );
}

/** The video's title and who can see it, asked for every upload to YouTube (lib/youtubePost.ts). */
export default function YoutubeOptions({
  value,
  onChange,
  text,
  format,
}: {
  value: YoutubeChoice;
  onChange: (v: YoutubeChoice) => void;
  /** The text YouTube gets: its first line is the title when the field is empty. */
  text: string;
  /** The Video / Short switch, where the screen has one. */
  format?: ReactNode;
}) {
  const t = useT(youtubePostMessages);
  return (
    <div className="grid gap-2" role="group" aria-label="YouTube">
      {format ? <Row label="YouTube"><div className="flex">{format}</div></Row> : <p className="text-xs font-semibold text-ink">YouTube</p>}
      <Row label={t('title')} htmlFor="yt-title">
        <div className="flex items-center gap-2">
          <input
            id="yt-title"
            value={value.title}
            onChange={(e) => onChange({ ...value, title: cleanTitle(e.target.value) })}
            placeholder={firstLine(text) || t('titlePh')}
            aria-describedby="yt-title-hint"
            maxLength={YT_TITLE_MAX}
            autoComplete="off"
            className="field !h-9 w-full max-w-md !py-0 !text-sm"
          />
          {value.title ? <span className="shrink-0 text-[11px] tabular-nums text-faint">{value.title.length}/{YT_TITLE_MAX}</span> : null}
        </div>
        <p id="yt-title-hint" className="mt-1 text-[11px] text-faint">{t('titleHint')}</p>
      </Row>
      <Row label={t('who')}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <SegmentedPills
            ariaLabel={`YouTube: ${t('who')}`}
            size="sm"
            trackClassName="!h-8"
            value={value.privacy}
            onChange={(privacy) => onChange({ ...value, privacy })}
            options={YT_PRIVACY.map((p) => ({ value: p, label: t(p) }))}
          />
          <span className="text-[11px] text-faint">{t(`${value.privacy}Note`)}</span>
        </div>
      </Row>
    </div>
  );
}
