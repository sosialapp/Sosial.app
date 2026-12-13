'use client';

import { useEffect, useRef, useState } from 'react';
import { bgCss } from '@/lib/linkPage';
import { backgroundHeld, lowPower, scrollBusy, scrollFrame, watchTilt } from '@/components/linkTilt';

/** Pixels shaded per frame at most (the costly pass): the light is soft, so a small buffer scaled up looks the same. */
const SHADE_BUDGET = 120_000;
/** Pixels in the final (cheap) pass at most: it carries the powder grain, so it runs near screen resolution. */
const GRAIN_BUDGET = 2_400_000;
/** Texels along the long side of the mix (the persistent dye the finger stirs). */
const MIX_SIZE = 448;
/** How far the mix reaches past the screen on each side, in screen heights (room for tilt and warp). */
const MARGIN = 0.35;
/** Radius of the stirring finger, in screen heights. */
const STIR_RADIUS = 0.11;
/** Eddies the finger leaves behind (pairs, one each side of its path), and their core radius. */
const EDDIES = 8;
const EDDY_RADIUS = 0.075;
/** Frames per second at most (the liquid moves slowly; this halves the battery cost). */
const FPS = 60;
/** Frames per second while nobody touches or tilts it: the currents drift so slowly it looks the same. */
const IDLE_FPS = 30;
/** How long after the last touch or tilt the liquid keeps its full frame rate, ms. */
const IDLE_AFTER = 2500;

const VERT = `attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}`;

const HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v;
float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+1.),f.x),f.y);}
float fb3(vec2 p){float s=0.,a=.55;for(int i=0;i<3;i++){s+=a*n(p);p=p*1.97+vec2(4.1,2.3);a*=.45;}return s;}
`;

// The mix: one channel, 1 = first liquid, 0 = second, living in "field space"
// (screen space plus a margin). Each frame it is carried along by the finger
// (whatever sits under it is dragged with it, like a spoon through batter), by
// the eddies it sheds on each side (they keep turning for a moment after it
// has passed, winding the colours into swirls), and by a churn while the
// phone is shaken. Nothing pulls it back: once folded in,
// the swirls stay. A slight push back toward pure liquid keeps the streaks
// crisp, like two doughs that marble instead of turning to mush.
const MIX = `${HEAD}
uniform sampler2D D;uniform vec2 H;uniform vec4 P;uniform vec3 W[${EDDIES}];uniform float E;uniform float T;uniform float dt;uniform float I;
void main(){
  vec2 x=(v*2.-1.)*H;
  if(I>.5){
    float l=x.y+.04+(fb3(x*2.+7.)-.5)*.12;
    gl_FragColor=vec4(vec3(smoothstep(-.012,.012,l)),1.);
    return;
  }
  vec2 d=x-P.xy;
  vec2 vel=P.zw*exp(-dot(d,d)/${(STIR_RADIUS * STIR_RADIUS).toFixed(4)});
  for(int i=0;i<${EDDIES};i++){vec2 r=x-W[i].xy;vel+=W[i].z*vec2(-r.y,r.x)*exp(-dot(r,r)/${(EDDY_RADIUS * EDDY_RADIUS).toFixed(5)});}
  vec2 cp=x*2.4+vec2(T*.21,-T*.17);
  float e=.04,n0=n(cp);
  vel+=vec2(n(cp+vec2(0.,e))-n0,n0-n(cp+vec2(e,0.)))/e*E*.4;
  float m=texture2D(D,(x-vel*dt)/(2.*H)+.5).r;
  m+=(smoothstep(0.,1.,m)-m)*(1.-exp(-dt*1.2));
  gl_FragColor=vec4(vec3(m),1.);
}`;

// Screen to field: the slow currents (two layers of warped noise) and the
// tilt (the level turns and lifts with the phone) bend where each pixel reads
// the mix. Mirrored on the CPU by fieldAt(), so the stir lands under the finger.
const FIELD = `
uniform float T;uniform vec2 G;uniform float E;
vec2 field(vec2 q,out vec2 w2){
  vec2 p=q*1.6;
  vec2 w=vec2(fb3(p+vec2(0.,T*.05)),fb3(p+vec2(5.2,1.3)-T*.04));
  vec2 c=p+2.6*w;
  w2=vec2(fb3(c+vec2(1.7,9.2)+T*.06),fb3(c+vec2(8.3,2.8)-T*.05));
  float a=G.x*.5,cs=cos(a),sn=sin(a);
  return vec2(cs*q.x+sn*q.y,cs*q.y-sn*q.x)+vec2((w2.y-.5)*.3,(w2.x-.5)*(.55+E*.7)+G.y*.25);
}`;

// The light (low resolution): reads the mix, raw and blurred, and lights the
// surface from a lamp that turns with the phone. Packs r = the raw mix, g =
// blurred liquid (where the powder scatters), b = shade, a = highlight. The
// raw mix is a smooth field, so it upscales cleanly; the final passes sharpen
// it into the edge at screen resolution (sharpened here, a stretched buffer
// showed its pixels along the edge on big screens).
const SHADE = `${HEAD}${FIELD}
uniform sampler2D D;uniform vec2 R;uniform vec2 H;
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*n(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}
float at(vec2 u){return texture2D(D,u).r;}
void main(){
  float asp=R.x/R.y;
  vec2 q=vec2((v.x-.5)*asp,v.y-.5);
  vec2 w2;
  vec2 x=field(q,w2);
  vec2 o=q*1.6+2.2*w2;
  float f=fbm(o);
  vec2 u=x/(2.*H)+.5;
  float c=at(u);
  vec2 k=vec2(.05)/(2.*H),k2=vec2(.11,0.)/(2.*H);
  float sft=(c*2.+at(u+k)+at(u-k)+at(u+vec2(k.x,-k.y))+at(u-vec2(k.x,-k.y))
    +at(u+k2)+at(u-k2)+at(u+k2.yx)+at(u-k2.yx))/10.;
  float e=.02;
  vec2 g=vec2(fbm(o+vec2(e,0.))-f,fbm(o+vec2(0.,e))-f)/e;
  vec3 nr=normalize(vec3(-g*.35,1.));
  vec3 L=normalize(vec3(-.4-G.x*.5,.6-G.y*.5,.7));
  float dif=.84+.16*dot(nr,L);
  float spec=pow(max(dot(reflect(-L,nr),vec3(0.,0.,1.)),0.),28.)*.3;
  gl_FragColor=vec4(c,sft,dif*(.86+.28*f)/1.3,spec*2.);
}`;

// The liquid (screen resolution, smooth): the mix as a continuous colour,
// lit and glossy. No grain: the low-resolution light upscales softly, so it
// reads as polished liquid with white highlights.
const SMOOTH = `${HEAD}
uniform sampler2D S;uniform vec3 A;uniform vec3 B;
void main(){
  vec4 s=texture2D(S,v);
  // The edge and its rim light, sharpened here at screen resolution.
  float m=smoothstep(.3,.7,s.r);
  float rim=exp(-abs(s.r-.5)*14.)*.36;
  float p=clamp(mix(m,s.g,.55),0.,1.);
  vec3 col=mix(B,A,smoothstep(0.,1.,p));
  col*=.72+.55*s.b;
  col+=vec3(1.)*(s.a+rim)*.55;
  gl_FragColor=vec4(col,1.);
}`;

/* ------------------------------------------------------------------ sand */
// Sand uses the liquid's own simulation (two colours fold, churn and marble
// under the finger or a tilt), but its final pass prints the mix as coloured
// flour: coarse grains, each almost purely one colour, matte, with clumps and
// the odd dark or pale grain. Blue flour folded into yellow reads as speckled
// grain, not a smooth liquid blend.

// The grains (screen resolution): a few pixels each, in clumps; no shine.
const FLOUR = `${HEAD}
uniform sampler2D S;uniform vec3 A;uniform vec3 B;uniform float K;
void main(){
  vec4 s=texture2D(S,v);
  // A grain per device pixel (a hair bigger on high-DPR screens), never a block:
  // the texture comes from the speckle density, not from big squares.
  vec2 px=gl_FragCoord.xy/max(1.,K*1.15);
  float r1=h(floor(px)),r2=h(floor(px)+vec2(71.3,13.1)),r3=h(floor(px)+vec2(5.3,88.1));
  // Smooth clumps and a finer waver make some patches hold more of one flour.
  float clump=n(px*.045);
  float fine=n(px*.4);
  // Flour never separates perfectly: even a pure-looking patch keeps a little
  // of the other colour (7%), which is what makes it read as mixed powder.
  float p=.5+(mix(smoothstep(.3,.7,s.r),s.g,.6)-.5)*.86;
  float grain=clamp(p+(clump-.5)*.24+(fine-.5)*.12,0.,1.);
  vec3 col=r1<grain?A:B;
  col=mix(col,mix(B,A,p),.1);
  col*=.84+.24*s.b;
  col*=.94+.1*r2;
  if(r3<.015)col*=.8;
  else if(r3>.99)col=mix(col,vec3(1.),.18);
  gl_FragColor=vec4(col,1.);
}`;

/** '#RRGGBB' (or '#RRGGBBAA' over `under`) to 0..1 channels. */
function rgb(hex: string, under?: number[]): number[] {
  const h = hex.replace('#', '');
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255 || 0);
  if (h.length === 8 && under) {
    const a = parseInt(h.slice(6, 8), 16) / 255;
    return c.map((x, i) => under[i] + (x - under[i]) * a);
  }
  return c;
}

// The shader's noise and field(), on the CPU: where the finger is, in field space.
const fr = (x: number) => x - Math.floor(x);
function hash(x: number, y: number): number {
  const a = fr(x * 0.1031);
  const b = fr(y * 0.1031);
  const d = a * (b + 33.33) + b * (a + 33.33) + a * (a + 33.33);
  return fr((a + d + b + d) * (a + d));
}
function noise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  const top = a + (b - a) * fx;
  return top + (c + (d - c) * fx - top) * fy;
}
function fb3(x: number, y: number): number {
  let s = 0;
  let a = 0.55;
  for (let i = 0; i < 3; i++) {
    s += a * noise(x, y);
    x = x * 1.97 + 4.1;
    y = y * 1.97 + 2.3;
    a *= 0.45;
  }
  return s;
}
function fieldAt(qx: number, qy: number, t: number, gx: number, gy: number, e: number): [number, number] {
  const px = qx * 1.6;
  const py = qy * 1.6;
  const cx = px + 2.6 * fb3(px, py + t * 0.05);
  const cy = py + 2.6 * fb3(px + 5.2 - t * 0.04, py + 1.3 - t * 0.04);
  const w2x = fb3(cx + 1.7 + t * 0.06, cy + 9.2 + t * 0.06);
  const w2y = fb3(cx + 8.3 - t * 0.05, cy + 2.8 - t * 0.05);
  const a = gx * 0.5;
  const cs = Math.cos(a);
  const sn = Math.sin(a);
  return [cs * qx + sn * qy + (w2y - 0.5) * 0.3, cs * qy - sn * qx + (w2x - 0.5) * (0.55 + e * 0.7) + gy * 0.25];
}

type Gl = WebGLRenderingContext;
type Target = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number };

function program(gl: Gl, frag: string): WebGLProgram | null {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERT);
  const fs = shader(gl.FRAGMENT_SHADER, frag);
  const p = gl.createProgram();
  if (!vs || !fs || !p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'a');
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

/** A texture to draw into (8-bit RGBA, which every WebGL 1 phone can render to), or null. */
function target(gl: Gl, w: number, h: number): Target | null {
  const tex = gl.createTexture();
  const fb = gl.createFramebuffer();
  if (!tex || !fb) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return ok ? { tex, fb, w, h } : null;
}

/**
 * Liquid Motion (Sosial Pages phase 3, slice 3): two liquids, drawn as fine
 * coloured powder, that slosh as the visitor tilts the phone (the mouse on
 * desktop). A finger or the pointer drags them into each other like cake
 * batter, a shake churns them, and the marbling stays where it was folded.
 *
 * Three small WebGL passes, kind to the battery: the mix (a 448-texel dye
 * the finger carries along), the light (at most SHADE_BUDGET pixels), and
 * a final colour pass (smooth liquid, or grain for sand). At most FPS frames
 * a second, paused in a background tab or off screen. Reduced motion gets one
 * still frame; without WebGL the CSS still frame (lib/linkPage bgCss) stays as
 * the wallpaper.
 *
 * `sand`: the same simulation and mixing, printed as two coloured flours.
 * It leans more heavily, sheds no curling eddies and only churns on a hard
 * shake, so it folds like dry powder; the final pass prints coarse matte
 * grains that land almost purely on one colour.
 */
export default function LinkLiquidBackground({
  color,
  color2,
  compact = false,
  speed = 1,
  className = '',
  sand = false,
}: {
  /** Coloured sand instead of two liquids. */
  sand?: boolean;
  color: string;
  color2: string;
  /** Inside the editor's phone frame: fill the frame, follow the mouse over it. */
  compact?: boolean;
  /** The page's animation speed (2 = twice as fast). */
  speed?: number;
  /** Extra classes (lp-bg-mobile: hidden where a desktop background takes over). */
  className?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  // Read by the running loop, so a colour change in the editor needs no restart.
  const live = useRef({ color, color2, speed });
  live.current = { color, color2, speed };
  const redraw = useRef<(() => void) | null>(null);

  useEffect(() => redraw.current?.(), [color, color2]);

  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv || failed) return;
    const gl = (cv.getContext('webgl', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'low-power', preserveDrawingBuffer: false }) ??
      cv.getContext('experimental-webgl')) as Gl | null;
    const progs = gl ? [MIX, SHADE, sand ? FLOUR : SMOOTH].map((src) => program(gl, src)) : [];
    if (!gl || progs.some((p) => !p)) {
      setFailed(true);
      return;
    }
    const [pMix, pShade, pGrain] = progs as WebGLProgram[];
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    const uniforms = (p: WebGLProgram, names: string[]) =>
      Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)])) as Record<string, WebGLUniformLocation | null>;
    const UM = uniforms(pMix, ['D', 'H', 'P', 'W', 'E', 'T', 'dt', 'I', 'S']);
    UM.W = gl.getUniformLocation(pMix, 'W[0]');
    const US = uniforms(pShade, ['D', 'R', 'H', 'T', 'G', 'E']);
    const UG = uniforms(pGrain, ['S', 'A', 'B', 'K']);

    // Reduced motion, or a low-power phone (components/linkTilt): one still frame.
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches || lowPower();
    /** When it was last touched, tilted or still settling (full frame rate until IDLE_AFTER later). */
    let active = performance.now();
    const undo: (() => void)[] = [];
    const targets: Target[] = [];
    const freeTarget = (t: Target | null) => {
      if (!t) return;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    };
    undo.push(() => targets.forEach(freeTarget));

    // Inside the editor the page scrolls in a frame: keep the liquid the size of the frame, held in place.
    const frame = compact ? scrollFrame(el) : null;
    if (frame) {
      const hold = () => {
        el.style.height = `${frame.clientHeight}px`;
        el.style.transform = `translate3d(0, ${frame.scrollTop}px, 0)`;
      };
      hold();
      frame.addEventListener('scroll', hold, { passive: true });
      const ro = new ResizeObserver(hold);
      ro.observe(frame);
      undo.push(() => {
        frame.removeEventListener('scroll', hold);
        ro.disconnect();
        el.style.height = '';
        el.style.transform = '';
      });
    }

    // State: the sloshing level (a spring toward the tilt), energy, and the stirring finger.
    const s = { tx: 0, ty: 0, gx: 0, gy: 0, vx: 0, vy: 0, energy: 0, px: 0.5, py: 0.5, mx: 0, my: 0, fvx: 0, fvy: 0, t: 12, shed: 0, next: 0 };
    // The eddies: x, y (field space), spin (radians a second at the core), a ring of EDDIES.
    const eddies = new Float32Array(EDDIES * 3);

    // The mix lives in its own pair of textures (read one, write the other).
    // Sized once per shape: a phone's URL bar coming and going must not wipe what was stirred.
    let mix: [Target, Target] | null = null;
    let half = [0.5, 0.5];
    let shade: Target | null = null;
    let grainK = 1;
    const aspect = () => (cv.clientWidth || 1) / (cv.clientHeight || 1);

    const pass = (p: WebGLProgram, out: Target | null, tex: WebGLTexture | null) => {
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
      gl.viewport(0, 0, out ? out.w : cv.width, out ? out.h : cv.height);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    };

    const makeMix = (asp: number): boolean => {
      const hx = asp / 2 + MARGIN;
      const hy = 0.5 + MARGIN;
      const long = Math.max(hx, hy);
      const w = Math.max(8, Math.round((MIX_SIZE * hx) / long));
      const h = Math.max(8, Math.round((MIX_SIZE * hy) / long));
      const a = target(gl, w, h);
      const b = target(gl, w, h);
      if (!a || !b) {
        freeTarget(a);
        freeTarget(b);
        return false;
      }
      if (mix) mix.forEach((t) => {
        freeTarget(t);
        targets.splice(targets.indexOf(t), 1);
      });
      targets.push(a, b);
      mix = [a, b];
      half = [hx, hy];
      // Pour the two liquids in, one over the other (sand: the fade).
      pass(pMix, a, b.tex);
      gl.uniform1i(UM.D, 0);
      gl.uniform2f(UM.H, hx, hy);
      gl.uniform1f(UM.I, 1);
      gl.uniform1f(UM.S, 7);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    };

    // The canvas and the light buffer: the wrapper's size, within their budgets.
    const size = (): boolean => {
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      if (!w || !h) return false;
      const scale = Math.min(Math.min(devicePixelRatio || 1, 2), Math.sqrt(GRAIN_BUDGET / (w * h)));
      grainK = Math.max(1, Math.round(scale));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      if (cv.width !== cw || cv.height !== ch) {
        cv.width = cw;
        cv.height = ch;
      }
      const ss = Math.min(scale * 0.6, Math.sqrt(SHADE_BUDGET / (w * h)));
      const sw = Math.max(1, Math.round(w * ss));
      const sh = Math.max(1, Math.round(h * ss));
      if (!shade || shade.w !== sw || shade.h !== sh) {
        const next = target(gl, sw, sh);
        if (!next) return false;
        if (shade) {
          freeTarget(shade);
          targets.splice(targets.indexOf(shade), 1);
        }
        targets.push(next);
        shade = next;
      }
      // A new shape the mix can't cover (a phone turned on its side): pour it again.
      const asp = w / h;
      if (!mix || asp / 2 > half[0] - MARGIN * 0.4 || asp / 2 < half[0] - MARGIN * 1.6) {
        if (!makeMix(asp)) return false;
      }
      return true;
    };

    let shown = false;
    const draw = () => {
      if (!mix || !shade) return;
      const a = rgb(live.current.color);
      const b = rgb(live.current.color2, a);
      pass(pShade, shade, mix[0].tex);
      gl.uniform1i(US.D, 0);
      gl.uniform2f(US.R, shade.w, shade.h);
      gl.uniform2f(US.H, half[0], half[1]);
      gl.uniform1f(US.T, s.t % 1200);
      gl.uniform2f(US.G, s.gx, s.gy);
      gl.uniform1f(US.E, s.energy);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pass(pGrain, null, shade.tex);
      gl.uniform1i(UG.S, 0);
      gl.uniform3f(UG.A, a[0], a[1], a[2]);
      gl.uniform3f(UG.B, b[0], b[1], b[2]);
      gl.uniform1f(UG.K, grainK);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!shown) {
        shown = true;
        cv.style.opacity = '1';
      }
    };
    redraw.current = draw;
    undo.push(() => {
      redraw.current = null;
    });

    let running = false;
    // Resizing a canvas clears it to black: paint the new size in the same
    // frame (waiting for the next loop tick showed a black flash).
    const sizer = new ResizeObserver(() => {
      if (size()) draw();
    });
    sizer.observe(cv);
    undo.push(() => sizer.disconnect());
    size(); // zero size for now: the ResizeObserver above sizes it once laid out

    if (still) {
      draw();
    } else {
      // Carry the mix along: the finger's drag and the shake's churn, in field space.
      const stir = (dt: number) => {
        if (!mix) return;
        const k = 1 - Math.exp(-dt * 12);
        s.fvx += (s.mx / dt - s.fvx) * k;
        s.fvy += (s.my / dt - s.fvy) * k;
        s.mx = 0;
        s.my = 0;
        const speedNow = Math.hypot(s.fvx, s.fvy);
        // Gentle tilting only sloshes; a real shake churns the colours into each
        // other. Flour takes a harder shake, and mixes less than liquid.
        const churn = sand ? (Math.max(0, s.energy - 0.35) / 0.65) * 0.3 : Math.max(0, s.energy - 0.15) / 0.85;
        let spin = 0;
        const fade = Math.exp(-dt * 1.1);
        for (let i = 0; i < EDDIES; i++) {
          eddies[i * 3 + 2] *= fade;
          spin = Math.max(spin, Math.abs(eddies[i * 3 + 2]));
        }
        if (speedNow < 0.002 && churn < 0.01 && spin < 0.05) return; // still: the mix stays exactly as it is
        const asp = aspect();
        const qx = (s.px - 0.5) * asp;
        const qy = 0.5 - s.py;
        const [fx, fy] = fieldAt(qx, qy, s.t % 1200, s.gx, s.gy, s.energy);
        const an = s.gx * 0.5;
        const cs = Math.cos(an);
        const sn = Math.sin(an);
        const vx = cs * s.fvx + sn * s.fvy;
        const vy = cs * s.fvy - sn * s.fvx;
        // While the finger moves it sheds a pair of eddies, one each side, turning
        // the way the drag shears them (like the wake behind a spoon).
        s.shed -= dt;
        // Liquid sheds curling eddies; flour is dry, so a drag only carries the
        // powder under it, with no swirls left behind.
        if (!sand && speedNow > 0.15 && s.shed <= 0) {
          s.shed = 0.09;
          const sp = Math.hypot(vx, vy) || 1;
          const nx = -vy / sp;
          const ny = vx / sp;
          const g = Math.min(16, speedNow * 8);
          for (const side of [1, -1]) {
            const i = s.next;
            s.next = (s.next + 1) % EDDIES;
            eddies[i * 3] = fx + nx * EDDY_RADIUS * 0.9 * side;
            eddies[i * 3 + 1] = fy + ny * EDDY_RADIUS * 0.9 * side;
            eddies[i * 3 + 2] = g * side;
          }
        }
        // A fast swipe is split into steps so the drag never jumps past the finger.
        const steps = Math.min(4, Math.max(1, Math.ceil((speedNow * dt) / (STIR_RADIUS * 0.4))));
        for (let i = 0; i < steps; i++) {
          pass(pMix, mix[1], mix[0].tex);
          gl.uniform1i(UM.D, 0);
          gl.uniform2f(UM.H, half[0], half[1]);
          gl.uniform4f(UM.P, fx, fy, vx, vy);
          gl.uniform3fv(UM.W, eddies);
          gl.uniform1f(UM.E, churn);
          gl.uniform1f(UM.T, s.t % 1200);
          gl.uniform1f(UM.dt, dt / steps);
          gl.uniform1f(UM.I, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          mix = [mix[1], mix[0]];
        }
      };

      /** Whether anything moved this frame, for the idle frame rate. */
      const step = (dt: number) => {
        s.t += dt * Math.max(0.25, live.current.speed) * (sand ? 0.65 : 1);
        // A heavy, slightly bouncy spring: the level overshoots a little, like liquid.
        // Flour is heavier still: it leans slowly and settles where it stops.
        const k = sand ? 7 : 18;
        const damp = sand ? 7 : 4.5;
        s.vx += ((s.tx - s.gx) * k - s.vx * damp) * dt;
        s.vy += ((s.ty - s.gy) * k - s.vy * damp) * dt;
        s.gx += s.vx * dt;
        s.gy += s.vy * dt;
        s.energy = Math.min(1, s.energy * Math.exp(-dt * 1.2) + Math.hypot(s.vx, s.vy) * dt * 0.6);
        stir(dt);
        if (Math.abs(s.vx) + Math.abs(s.vy) > 1e-3 || s.energy > 0.02 || Math.hypot(s.fvx, s.fvy) > 0.002) active = performance.now();
      };

      let raf = 0;
      let last = 0;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        // A dialog covers it, or the page is scrolling over it: keep the last
        // frame (time stands still too, so it resumes without a jump).
        if (backgroundHeld() || scrollBusy()) {
          last = 0;
          return;
        }
        const busy = now - active < IDLE_AFTER;
        if (now - last < 1000 / (busy ? FPS : IDLE_FPS) - 2) return;
        const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / FPS;
        last = now;
        step(dt);
        draw();
      };
      // Runs only while visible: on screen, and the tab in front.
      let onScreen = true;
      const sync = () => {
        const want = onScreen && !document.hidden;
        if (want && !running) {
          running = true;
          last = 0;
          raf = requestAnimationFrame(loop);
        } else if (!want && running) {
          running = false;
          cancelAnimationFrame(raf);
        }
      };
      const io = new IntersectionObserver(([e]) => {
        onScreen = e.isIntersecting;
        sync();
      });
      io.observe(el);
      document.addEventListener('visibilitychange', sync);
      sync();
      undo.push(() => {
        running = false;
        cancelAnimationFrame(raf);
        io.disconnect();
        document.removeEventListener('visibilitychange', sync);
      });

      // Tilt (gyro, or the mouse): the level follows.
      const area: HTMLElement | Window = compact ? frame ?? el.parentElement ?? el : window;
      undo.push(
        watchTilt(
          (nx, ny) => {
            if (Math.abs(nx - s.tx) + Math.abs(ny - s.ty) > 1e-3) active = performance.now();
            s.tx = nx;
            s.ty = ny;
          },
          { compact, area },
        ),
      );

      // Stir: a finger on the page, or the moving mouse, drags the liquid under it along.
      let lx = -1;
      let ly = -1;
      const stirAt = (x: number, y: number) => {
        const r = cv.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (lx >= 0) {
          // In screen heights, y up (the field's units).
          s.mx += (x - lx) / r.height;
          s.my -= (y - ly) / r.height;
        }
        lx = x;
        ly = y;
        active = performance.now();
        s.px = (x - r.left) / r.width;
        s.py = (y - r.top) / r.height;
      };
      const onTouch = (e: TouchEvent) => {
        const t = e.touches[0];
        if (t) stirAt(t.clientX, t.clientY);
      };
      const onTouchStart = (e: TouchEvent) => {
        lx = -1;
        onTouch(e);
      };
      const onPointer = (e: PointerEvent) => {
        if (e.pointerType !== 'touch') stirAt(e.clientX, e.clientY);
      };
      const onLeave = () => {
        lx = -1;
      };
      area.addEventListener('touchstart', onTouchStart as EventListener, { passive: true });
      area.addEventListener('touchmove', onTouch as EventListener, { passive: true });
      area.addEventListener('pointermove', onPointer as EventListener, { passive: true });
      area.addEventListener('pointerleave', onLeave, { passive: true });
      undo.push(() => {
        area.removeEventListener('touchstart', onTouchStart as EventListener);
        area.removeEventListener('touchmove', onTouch as EventListener);
        area.removeEventListener('pointermove', onPointer as EventListener);
        area.removeEventListener('pointerleave', onLeave);
      });
    }

    // The GPU took the context back (rare on phones): fall back for this visit.
    const lost = (e: Event) => {
      e.preventDefault();
      setFailed(true);
    };
    cv.addEventListener('webglcontextlost', lost);
    undo.push(() => cv.removeEventListener('webglcontextlost', lost));

    return () => {
      undo.forEach((f) => f());
      gl.deleteBuffer(buf);
      progs.forEach((p) => p && gl.deleteProgram(p));
    };
  }, [compact, failed, sand]);

  if (failed) {
    return (
      <div
        aria-hidden="true"
        className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-x-0 top-0 h-full' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
        style={{ background: bgCss(sand ? 'sand' : 'liquid', color, color2) }}
      />
    );
  }

  return (
    <div
      ref={wrap}
      aria-hidden="true"
      data-lp-liquid=""
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-x-0 top-0 h-full' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: bgCss(sand ? 'sand' : 'liquid', color, color2) }}
    >
      <canvas ref={canvas} className="block h-full w-full opacity-0 transition-opacity duration-700" />
    </div>
  );
}
