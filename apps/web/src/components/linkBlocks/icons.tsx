import {
  ArrowRight, Bell, BookOpen, Bookmark, Briefcase, Calendar, CalendarCheck, Camera, Car, Clock, Code, Coffee, CreditCard, Crown, Diamond, DollarSign,
  Download, Dumbbell, ExternalLink, FileText, Film, Flame, Gamepad2, Gift, Globe, GraduationCap, Headphones, Heart, House, Image, Leaf, Lightbulb, Link,
  Mail, MapPin, Megaphone, MessageCircle, Mic, Moon, Music, Newspaper, Palette, PenLine, Percent, Phone, Plane, Play, Podcast, Radio, Rocket,
  Scissors, Send, Shield, Shirt, ShoppingBag, ShoppingCart, Smile, Sparkles, Star, Store, Sun, Tag, ThumbsUp, Ticket, Trophy, Tv, User, Users,
  Utensils, Video, Wrench, Zap, type LucideIcon,
} from 'lucide-react';
import NextImage from 'next/image';
import { BrandIcon, type BrandProvider } from '@/components/BrandIcon';
import { ICON_EM, type BrandTone, type LucideIconName, type ResolvedIcon } from '@/lib/linkBlockStyle';

/**
 * Icons a link page button can carry (lib/linkBlockStyle). Plain lucide-react
 * components and the app's brand marks, so they render on the server; only
 * the ones a page uses end up in its HTML.
 */
export const LUCIDE: Record<LucideIconName, LucideIcon> = {
  Link, Globe, ExternalLink, ArrowRight, Play, Download, Send,
  ShoppingBag, ShoppingCart, Store, Tag, Gift, CreditCard, DollarSign, Percent, Ticket,
  Heart, Star, Sparkles, Zap, Flame, Crown, Diamond, Trophy, Rocket, Lightbulb,
  Music, Headphones, Mic, Podcast, Radio, Video, Film, Tv, Camera, Image, Gamepad2,
  BookOpen, Newspaper, PenLine, FileText, Bookmark, Megaphone,
  Mail, MessageCircle, Phone, Bell, Calendar, CalendarCheck, Clock, MapPin, House,
  User, Users, Briefcase, GraduationCap, Code, Palette, Wrench, Scissors, Shirt,
  Coffee, Utensils, Plane, Car, Dumbbell, Leaf, Sun, Moon, Smile, ThumbsUp, Shield,
};

/** One block icon, sized in em of the button's text. */
export function BlockIconMark({ icon, images, tone, radius }: { icon: ResolvedIcon; images: Record<string, string>; tone?: BrandTone; radius?: number }) {
  const size = `${ICON_EM[icon.size]}em`;
  const box = { width: size, height: size };
  if (icon.kind === 'image') {
    const src = images[icon.media_id];
    const corners = radius === undefined ? undefined : { borderRadius: `${radius}%` };
    // Not signed (yet): keep the space so the words don't jump. A resized copy
    // (a 31px icon used to download the whole upload, often 640px and up);
    // a local preview (blob:) is shown as it is.
    return src ? (
      <NextImage src={src} alt="" width={128} height={128} sizes="48px" quality={90} unoptimized={!/^https:/.test(src)} className="lp-icon lp-btn-media object-cover" style={{ ...box, ...corners }} />
    ) : <span className="lp-icon" style={{ ...box, ...corners }} aria-hidden="true" />;
  }
  if (icon.kind === 'brand') {
    if (tone === 'brand') {
      return <BrandIcon provider={icon.name as BrandProvider} badge={false} className="lp-icon" style={box} />;
    }
    const ink = tone === 'black' ? '#000000' : tone === 'white' ? '#FFFFFF' : undefined;
    return <BrandIcon provider={icon.name as BrandProvider} mono className="lp-icon" style={{ ...box, ...(ink ? { color: ink } : {}) }} />;
  }
  const Icon = LUCIDE[icon.name];
  return <Icon className="lp-icon" style={box} aria-hidden="true" strokeWidth={2} />;
}
