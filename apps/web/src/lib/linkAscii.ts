/**
 * The ASCII wallpaper (p210): a page of characters whose density follows a
 * slowly folding liquid field, coloured by two inks that flow into each other
 * the way the Liquid wallpaper's colours do, on the page's background colour.
 * The phone's tilt leans the field (the mouse on desktop) and, in the app, a
 * finger sends a ripple through it.
 *
 * Pure and shared: the web's LinkLiveBackground and the app's
 * LinkMotionBackground compile ASCII_FRAG; bgCss and the app's still layer
 * paint asciiStill() until the shader runs (and where motion is off).
 * src/utils/linkAscii.ts is a copy (a test keeps the two in step).
 */

/** Light to dense, as drawn by the shader's 5x5 glyphs. */
export const ASCII_RAMP = ' .:-=+*#%@';

/** Cell size in CSS / layout pixels. */
export const ASCII_CELL = 9;

/**
 * Each glyph's five rows (top first), five bits a row, left pixel highest.
 * The shader takes them as three numbers (rows 1-2, rows 3-4, row 5), each
 * under 1024, so they stay exact even on a phone whose GPU only has mediump.
 */
const GLYPHS: [number, number, number, number, number][] = [
  [0, 0, 0, 0, 0], // ' '
  [0, 0, 0, 0, 4], // .
  [0, 4, 0, 4, 0], // :
  [0, 0, 14, 0, 0], // -
  [0, 14, 0, 14, 0], // =
  [0, 4, 14, 4, 0], // +
  [21, 14, 31, 14, 21], // *
  [10, 31, 10, 31, 10], // #
  [25, 26, 4, 11, 19], // %
  [14, 17, 23, 16, 15], // @
];

export const asciiGlyphCodes = (): [number, number, number][] => GLYPHS.map((r) => [r[0] * 32 + r[1], r[2] * 32 + r[3], r[4]]);

const glyphChain = asciiGlyphCodes()
  .map(([a, b, c], i) => (i === 0 ? '' : `if(l<${i}.5)return vec3(${a}.,${b}.,${c}.);`))
  .join('');

/**
 * The fragment shader. Uniforms: R canvas px, T seconds, G tilt (-1..1),
 * C1 background, C2 and C3 the two inks, S cell size in canvas px,
 * P finger (x, y from the bottom, 0..1; z strength; zero on the web).
 */
export const ASCII_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v;
uniform vec2 R;
uniform float T;
uniform vec2 G;
uniform vec3 C1;
uniform vec3 C2;
uniform vec3 C3;
uniform float S;
uniform vec3 P;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.55;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.02+vec2(3.1,7.7);a*=.48;}return s;}
vec3 glyph(float l){if(l<.5)return vec3(0.);${glyphChain}return vec3(0.);}
float pixelOn(vec3 g,vec2 c){
  vec2 gp=floor(c*7.)-1.;
  if(gp.x<0.||gp.y<0.||gp.x>4.||gp.y>4.)return 0.;
  float row=4.-gp.y;
  float col=4.-gp.x;
  float val=row<2.?g.x:(row<4.?g.y:g.z);
  float shift=row<2.?(1.-row)*5.+col:(row<4.?(3.-row)*5.+col:col);
  return mod(floor(val/exp2(shift)+.001),2.);
}
void main(){
  float cs=max(S,4.);
  vec2 px=v*R;
  vec2 cell=floor(px/cs);
  vec2 c=fract(px/cs);
  float asp=R.x/R.y;
  vec2 cc=(cell+.5)*cs/R.y;
  vec2 p=(cc-vec2(asp*.5,.5))*2.4;
  float t=T*.06;
  vec2 w=vec2(fbm(p*.9+vec2(0.,t)),fbm(p*.9+vec2(5.2,-t)));
  vec2 q=p+1.4*w+G*.35;
  float f=fbm(q*1.3+vec2(t*.5,-t*.3));
  float d=length(cc-vec2(P.x*asp,P.y));
  f+=P.z*.5*exp(-d*d*30.)*(.6+.4*sin(d*38.-T*7.));
  f=clamp((f-.33)*2.,0.,1.);
  float m=smoothstep(.36,.64,fbm(q*.75-vec2(t*.8,t*.45)+3.7));
  float on=pixelOn(glyph(floor(f*9.99)),c);
  vec3 ink=mix(C2,C3,m);
  // Dense characters bright, light ones dim: depth, and the page stays readable.
  vec3 col=mix(C1,ink,on*(.5+.5*f));
  col=mix(col,ink,.05*f*(1.-on));
  gl_FragColor=vec4(col,1.);
}`;

/**
 * The still frame: rows of characters on the background, the two inks
 * running across in bands. viewBox 400 x 600, so it covers like the others.
 */
export function asciiStill(c1: string, c2: string, c3: string = c2): string {
  const cols = 55;
  const rows = 50;
  const lines: string[] = [];
  for (let y = 0; y < rows; y += 1) {
    let a = '';
    let b = '';
    for (let x = 0; x < cols; x += 1) {
      const f = 0.5 + 0.25 * Math.sin(x * 0.31 + y * 0.17) + 0.25 * Math.sin(x * 0.11 - y * 0.23 + 1.3);
      const ch = ASCII_RAMP[Math.min(9, Math.max(0, Math.floor(f * 9.99)))];
      // Which ink: a slow diagonal band, like the liquid's two colours.
      const second = Math.sin(x * 0.09 + y * 0.07) > 0;
      a += second ? ' ' : ch;
      b += second ? ch : ' ';
    }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/ /g, ' ');
    const yy = 12 * y + 10;
    lines.push(`<text y='${yy}' fill='${c2}'>${esc(a)}</text><text y='${yy}' fill='${c3}'>${esc(b)}</text>`);
  }
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 600' preserveAspectRatio='xMidYMid slice'><rect width='400' height='600' fill='${c1}'/><g font-family='Menlo, Consolas, monospace' font-size='12' font-weight='700' opacity='.62'>${lines.join('')}</g></svg>`;
}
