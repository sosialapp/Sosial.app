'use client';

import dynamic from 'next/dynamic';

/**
 * The link page's heavy, optional parts, each in its own chunk: a page
 * downloads one only when it uses it. A plain page skips GSAP (Aurora), the
 * WebGL liquid and sand, the pointer effects, the background and cover
 * videos and the stickers, about 40 kB of script.
 *
 * Still rendered on the server, so each one's still frame (its CSS
 * background, its poster) is in the HTML from the first paint; the script
 * follows and brings it to life.
 */
/**
 * While one of these chunks is in flight the page's still frame stays
 * underneath. An explicit fallback keeps a first-time selection inside the
 * phone preview instead of suspending the editor's whole route.
 */
const Loading = () => null;

export const LazyMotionBackground = dynamic(() => import('@/components/LinkMotionBackground'), { loading: Loading });
export const LazySilkBackground = dynamic(() => import('@/components/LinkSilkBackground'), { loading: Loading });
export const LazyLiquidBackground = dynamic(() => import('@/components/LinkLiquidBackground'), { loading: Loading });
export const LazyLiveBackground = dynamic(() => import('@/components/LinkLiveBackground'), { loading: Loading });
export const LazyPixelBackground = dynamic(() => import('@/components/LinkPixelBackground'), { loading: Loading });
export const LazyParallaxBackground = dynamic(() => import('@/components/LinkParallaxBackground'), { loading: Loading });
export const LazyVideoBackground = dynamic(() => import('@/components/LinkVideoBackground'), { loading: Loading });
export const LazyCoverVideo = dynamic(() => import('@/components/LinkCoverVideo'), { loading: Loading });
export const LazyInteractions = dynamic(() => import('@/components/LinkInteractions'), { loading: Loading });
export const LazyStickers = dynamic(() => import('@/components/LinkStickers'), { loading: Loading });
export const LazyTiltPrompt = dynamic(() => import('@/components/LinkTiltPrompt'), { loading: Loading });
