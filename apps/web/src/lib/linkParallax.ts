/**
 * The five pixel parallax scenes in public/link-bg. Each one is a 320x180
 * landscape split into transparent layers, tiled horizontally. The numbers
 * come from the source parallax JSON (scroll factors); `focus` picks the
 * slice of the wide scene shown on a portrait phone, and top/edge are the
 * sky colours above and at the scene's top edge.
 */

export type ParallaxScene = 'deep_space' | 'haunted_forest' | 'neon_city' | 'sakura' | 'sunny_meadow';

export interface ParallaxSceneDef {
  /** Folder in public/link-bg. */
  folder: string;
  /** Horizontal movement per layer, far to near. */
  factors: number[];
  /** 0..1: which part of the scene a portrait crop centres on. */
  focus: number;
  /** Sky above the scene, and the colour where the scene starts. */
  top: string;
  edge: string;
}

export const PARALLAX_SCENES: Record<ParallaxScene, ParallaxSceneDef> = {
  deep_space: { folder: 'deep-space', factors: [0, 0.08, 0.2, 0.5, 1], focus: 0.24, top: '#010104', edge: '#04040e' },
  haunted_forest: { folder: 'haunted-gothic-forest', factors: [0, 0.12, 0.3, 0.6, 1], focus: 0.5, top: '#03060d', edge: '#080c18' },
  neon_city: { folder: 'neon-city-night', factors: [0, 0.15, 0.3, 0.55, 1], focus: 0.58, top: '#05030c', edge: '#0c061e' },
  sakura: { folder: 'sakura-dusk', factors: [0, 0.12, 0.3, 0.6, 1], focus: 0.58, top: '#150f2a', edge: '#281e50' },
  sunny_meadow: { folder: 'sunny-meadow', factors: [0, 0.06, 0.15, 0.35, 1], focus: 0.28, top: '#2e7bb8', edge: '#5aaaf0' },
};

export const PARALLAX_BG = Object.keys(PARALLAX_SCENES) as ParallaxScene[];

export const isParallaxBg = (v: unknown): v is ParallaxScene =>
  typeof v === 'string' && v in PARALLAX_SCENES;
