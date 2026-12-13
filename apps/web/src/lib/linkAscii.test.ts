import { describe, expect, it } from 'vitest';
import { ASCII_FRAG, ASCII_RAMP, asciiGlyphCodes, asciiStill } from './linkAscii';
import { bgCss, BG_ALIVE, BG_KINDS, cleanAppearance, resolveLook } from './linkPage';

/** The shader's pixelOn(), in JS: is pixel (col, row from the top) of a glyph lit? */
function lit([a, b, c]: [number, number, number], col: number, row: number): boolean {
  const val = row < 2 ? a : row < 4 ? b : c;
  const shift = row < 2 ? (1 - row) * 5 + (4 - col) : row < 4 ? (3 - row) * 5 + (4 - col) : 4 - col;
  return Math.floor(val / 2 ** shift + 0.001) % 2 === 1;
}
const picture = (code: [number, number, number]) =>
  Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => (lit(code, c, r) ? '#' : '.')).join(''));

describe('ASCII wallpaper', () => {
  it('decodes its glyphs the way the shader reads them', () => {
    const codes = asciiGlyphCodes();
    expect(codes).toHaveLength(ASCII_RAMP.length);
    expect(picture(codes[5])).toEqual(['.....', '..#..', '.###.', '..#..', '.....']); // +
    expect(picture(codes[9])).toEqual(['.###.', '#...#', '#.###', '#....', '.####']); // @
    expect(picture(codes[0]).join('')).not.toContain('#');
    // Under 1024, so exact on a mediump GPU.
    expect(Math.max(...codes.flat())).toBeLessThan(1024);
    // Every glyph but the space is in the shader.
    for (const [a, b, c] of codes.slice(1)) expect(ASCII_FRAG).toContain(`vec3(${a}.,${b}.,${c}.)`);
  });

  it('is a live wallpaper with a still frame in all three colours', () => {
    expect(BG_KINDS.some((k) => k.value === 'ascii')).toBe(true);
    expect(BG_ALIVE).toContain('ascii');
    const svg = asciiStill('#101010', '#22FF88', '#FF5FA2');
    for (const c of ['#101010', '#22FF88', '#FF5FA2']) expect(svg).toContain(c);
    expect(bgCss('ascii', '#101010', '#22FF88', '#FF5FA2')).toContain(encodeURIComponent('#FF5FA2'));
  });

  it('keeps the second ink for ASCII only, and falls back to one ink', () => {
    expect(cleanAppearance({ bg: { kind: 'ascii', color: '#101010', color2: '#22FF88', color3: '#FF5FA2' } }).bg).toEqual({ kind: 'ascii', color: '#101010', color2: '#22FF88', color3: '#FF5FA2' });
    expect(cleanAppearance({ bg: { kind: 'topo', color: '#101010', color2: '#22FF88', color3: '#FF5FA2' } }).bg).toEqual({ kind: 'topo', color: '#101010', color2: '#22FF88' });
    expect(cleanAppearance({ bg: { kind: 'ascii', color: '#101010', color3: 'pink' } }).bg).toEqual({ kind: 'ascii', color: '#101010' });
    const look = resolveLook('ink', { bg: { kind: 'ascii', color: '#101010', color2: '#22FF88' } });
    expect(look.bgColor3).toBe('#22FF88');
    expect(look.bgMotion).toBe(true);
    expect(resolveLook('ink', { bg: { kind: 'ascii', color: '#101010', color2: '#22FF88', color3: '#FF5FA2' } }).bgColor3).toBe('#FF5FA2');
  });
});
