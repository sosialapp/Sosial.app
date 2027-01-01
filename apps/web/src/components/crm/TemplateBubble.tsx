'use client';

import { Copy, ExternalLink, FileText, Image as ImageIcon, Phone, Reply, Video } from '@/components/icons';
import SafeImg from '@/components/SafeImg';
import type { TemplateView } from '@/lib/whatsappTemplates';

/** A template as the customer sees it in WhatsApp. */
export default function TemplateBubble({ view, photo, fileName, small = false }: {
  view: TemplateView;
  /** A link to the photo on top, when there is one to show. */
  photo?: string | null;
  fileName?: string | null;
  small?: boolean;
}) {
  const kind = view.header.kind;
  const Icon = kind === 'video' ? Video : kind === 'document' ? FileText : ImageIcon;
  return (
    <div className={`wa-out wa-first min-w-0 max-w-full p-1 leading-[1.35] ${small ? 'text-[13px]' : 'text-[14.5px]'}`}>
      {kind === 'image' && photo ? <SafeImg src={photo} alt="Photo on top" className="max-h-52 w-full rounded-[7px] object-cover" />
        : kind === 'image' || kind === 'video' || kind === 'document' ? (
          <span className={`flex items-center gap-2 rounded-[7px] bg-black/[0.07] px-3 text-[13px] font-bold text-[var(--wa-quiet)] dark:bg-black/25 ${kind === 'document' || small ? 'py-2.5' : 'justify-center py-10'}`}>
            <Icon className="h-5 w-5 shrink-0" aria-hidden="true" /><span className="truncate">{fileName || (kind === 'image' ? 'Photo' : kind === 'video' ? 'Video' : 'PDF')}</span>
          </span>
        ) : null}
      <div className="px-1.5 py-1">
        {kind === 'text' && view.header.text ? <p className="mb-1 break-words font-bold">{view.header.text}</p> : null}
        <p className="whitespace-pre-wrap break-words">{view.body}</p>
        {view.footer ? <p className="mt-1 break-words text-[12px] text-[var(--wa-quiet)]">{view.footer}</p> : null}
      </div>
      {view.buttons.length ? (
        <div className="-mx-1 -mb-1">
          {view.buttons.map((b, i) => {
            const B = b.type === 'URL' ? ExternalLink : b.type === 'PHONE_NUMBER' ? Phone : b.type === 'COPY_CODE' ? Copy : Reply;
            return (
              <span key={i} className="flex min-h-9 items-center justify-center gap-1.5 border-t border-black/10 px-2 py-1.5 text-center text-[13.5px] font-bold text-[color-mix(in_srgb,var(--wa-green)_78%,var(--wa-text))] dark:border-white/10">
                <B className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{b.text || 'Button'}</span>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
