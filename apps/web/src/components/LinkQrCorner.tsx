'use client';

import { lazy, Suspense, useState, type ComponentProps } from 'react';
import { QrCode } from 'lucide-react';

const load = () => import('@/components/LinkQrWheel');
const LinkQrWheel = lazy(load);

type Props = Omit<ComponentProps<typeof import('@/components/LinkQrWheel').default>, 'autoOpen'>;

/**
 * The page's QR corner button. The wheel itself (QR maths, every brand icon,
 * the slice art) is most of a link page's script and few visitors open it,
 * so it loads on the first tap, starting as soon as a finger or pointer
 * comes near the button.
 */
export default function LinkQrCorner(props: Props) {
  const [armed, setArmed] = useState(false);
  if (!props.items.length) return null;
  const button = (
    <button
      type="button"
      onClick={() => setArmed(true)}
      onPointerEnter={() => void load()}
      onTouchStart={() => void load()}
      onFocus={() => void load()}
      aria-label="Show QR code"
      aria-haspopup="dialog"
      title="QR code"
      className={`lp-btn lp-corner grid place-items-center ${props.compact ? 'h-8 w-8' : 'h-10 w-10'}`}
    >
      <QrCode className={props.compact ? 'h-3.5 w-3.5' : 'h-[18px] w-[18px]'} strokeWidth={2.2} aria-hidden="true" />
    </button>
  );
  if (!armed) return button;
  return (
    <Suspense fallback={button}>
      <LinkQrWheel {...props} autoOpen />
    </Suspense>
  );
}
