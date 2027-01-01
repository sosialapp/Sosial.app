import { ShoppingBag } from '@/components/icons';

/** Our own mark for a connected shop (p381), next to the round marks of the networks. */
export function ShopMark({ className = 'h-11 w-11' }: { className?: string }) {
  return <span className={`grid shrink-0 place-items-center rounded-full bg-[#7F54B3] text-white ${className}`}><ShoppingBag className="h-1/2 w-1/2" aria-hidden="true" /></span>;
}
