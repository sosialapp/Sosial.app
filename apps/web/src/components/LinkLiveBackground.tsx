'use client';

import { useEffect, useRef, useState } from 'react';
import { bgCss } from '@/lib/linkPage';
import { backgroundHeld, lowPower, scrollBusy, watchTilt } from '@/components/linkTilt';
import { ASCII_CELL, ASCII_FRAG } from '@/lib/linkAscii';

/**
 * The live wallpapers: topographic contours, a pixel landscape, a waving grid
 * and a 3D grid tunnel. One small WebGL shader each, drawn at up to 60fps and
 * capped to a sane buffer size, so a mid-range phone stays smooth.
 *
 * Colours come from the page (background + pattern colour), the phone's gyro
 * (the mouse on desktop) leans them, and the CSS still frame from lib/linkPage
 * is underneath from the first paint. Reduced motion or a low-power phone gets
 * one still frame. The tunnel is the exception: it scrolls on its own without
 * following the gyro.
 */

export type LiveBgKind = 'topo' | 'tunnel' | 'ascii';

const VERT = 'attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}';

const HEAD = `
#extension GL_OES_standard_derivatives : enable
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
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.55;for(int i=0;i<4;i++){s+=a*noise(p);p=p*2.02+vec2(3.1,7.7);a*=.48;}return s;}
float bayer2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
float bayer4(vec2 a){return bayer2(.5*a)*.25+bayer2(a);}
// Distance from a fragment to the nearest grid line, in cell units.
float lineAt(vec2 g,float w){vec2 f=fract(g);vec2 e=min(f,vec2(1.)-f);float d=min(e.x,e.y);return 1.-smoothstep(0.,w,d);}
`;

/** Thin contour lines that flow and merge, like the reference topographic map. */
const TOPO = `${HEAD}
void main(){
  float asp=R.x/R.y;
  vec2 p=(v-.5)*vec2(asp,1.)*2.7;
  float t=T*.04;
  // A slow domain warp makes the contours flow into each other and split
  // again, the way a liquid surface folds without tearing.
  vec2 w=vec2(fbm(p*1.05+vec2(0.,t)),fbm(p*1.05+vec2(4.3,-t)));
  vec2 q=p+1.15*w+G*.18;
  float f=fbm(q*1.2)+.22*fbm(q*2.7-vec2(t*.6,-t*.35));
  float b=f*14.;
  float d=abs(fract(b)-.5);
  float lineW=clamp(fwidth(b)*1.5,.02,.04);
  float ink=1.-smoothstep(0.,lineW,d);
  vec3 col=mix(C1,C2,ink);
  gl_FragColor=vec4(col,1.);
}`;

/** A perspective floor-and-ceiling grid scrolling toward the viewer. */
const TUNNEL = `${HEAD}
void main(){
  vec2 p=v*2.-1.;
  p.x*=R.x/R.y;
  float y=abs(p.y);
  float depth=y+.055;
  float x=p.x/depth;
  float z=1./depth*1.15+T*.5;
  float wx=fwidth(x*.85)*1.3;
  float wz=fwidth(z)*1.3;
  float lx=1.-smoothstep(0.,max(.02,wx),abs(fract(x*.85)-.5)*2.);
  float lz=1.-smoothstep(0.,max(.05,wz),abs(fract(z)-.5)*2.);
  float fade=smoothstep(.015,.22,y);
  float line=max(lx,lz)*fade;
  vec3 col=mix(C1,C2,line);
  col*=.86+.32*(1.-smoothstep(0.,.75,y));
  gl_FragColor=vec4(col,1.);
}`;

// The ASCII wallpaper's shader is shared with the app (lib/linkAscii).
const FRAGS: Record<LiveBgKind, string> = { topo: TOPO, tunnel: TUNNEL, ascii: ASCII_FRAG };

const rgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})/i.exec(hex);
  if (!m) return [0, 0, 0];
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) as [number, number, number];
};

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || lowPower();
const FPS = 60;

function program(gl: WebGLRenderingContext, frag: string): WebGLProgram | null {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
    if (process.env.NODE_ENV !== 'production') console.error('[link-live] shader:', gl.getShaderInfoLog(s));
    return null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERT);
  const fs = shader(gl.FRAGMENT_SHADER, frag);
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'a');
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

export default function LinkLiveBackground({
  kind,
  color,
  color2,
  color3,
  compact = false,
  speed = 1,
  className = '',
}: {
  kind: LiveBgKind;
  color: string;
  color2: string;
  /** ASCII: the second ink (defaults to color2). */
  color3?: string;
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
  // Read every frame, so a colour change in the editor needs no restart.
  const live = useRef({ color, color2, color3: color3 ?? color2, speed });
  live.current = { color, color2, color3: color3 ?? color2, speed };

  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv || failed) return;
    const gl = cv.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false,
      powerPreference: 'low-power', preserveDrawingBuffer: false,
    }) as WebGLRenderingContext | null;
    if (!gl || !gl.getExtension('OES_standard_derivatives')) {
      if (process.env.NODE_ENV !== 'production') console.warn('[link-live] webgl or derivatives unavailable');
      setFailed(true);
      return;
    }
    const prog = program(gl, FRAGS[kind]);
    if (!prog) {
      setFailed(true);
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uR = u('R');
    const uT = u('T');
    const uG = u('G');
    const uC1 = u('C1');
    const uC2 = u('C2');
    const uC3 = u('C3');
    const uS = u('S');

    let raf = 0;
    let running = false;
    let onScreen = true;
    let start = performance.now();
    let last = 0;
    let tx = 0;
    let ty = 0;
    let gx = 0;
    let gy = 0;

    const resize = () => {
      const w = Math.max(1, cv.clientWidth);
      const h = Math.max(1, cv.clientHeight);
      const scale = Math.max(0.85, Math.min(devicePixelRatio || 1, 2, Math.sqrt(1_250_000 / (w * h))));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      if (cw === cv.width && ch === cv.height) return;
      cv.width = cw;
      cv.height = ch;
      gl.viewport(0, 0, cw, ch);
      gl.uniform2f(uR, cw, ch);
      gl.uniform1f(uS, ASCII_CELL * (cw / w));
    };

    /** The moment last painted, so a resize repaints that same frame. */
    let shownAt = 0;
    const draw = (now: number) => {
      shownAt = now;
      const t = ((now - start) / 1000) * Math.max(0.2, live.current.speed);
      gx += (tx - gx) * 0.06;
      gy += (ty - gy) * 0.06;
      gl.uniform1f(uT, t);
      gl.uniform2f(uG, gx, gy);
      gl.uniform3fv(uC1, rgb(live.current.color));
      gl.uniform3fv(uC2, rgb(live.current.color2));
      gl.uniform3fv(uC3, rgb(live.current.color3));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (cv.style.opacity !== '1') cv.style.opacity = '1';
    };

    resize();
    // Resizing clears the canvas: paint the new size at once (no black frame).
    const ro = new ResizeObserver(() => {
      resize();
      draw(shownAt || (still() ? start + 6000 : performance.now()));
    });
    ro.observe(cv);

    // While the page scrolls the frame holds, and the clock is held with it
    // (start moves on by the pause), so it resumes where it stopped.
    let paused = 0;
    const loop = (now: number) => {
      if (!running) return;
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (scrollBusy() || backgroundHeld()) {
        if (!paused) paused = now;
        return;
      }
      if (paused) {
        start += now - paused;
        paused = 0;
      }
      if (now - last < 1000 / FPS - 2) return;
      last = now;
      draw(now);
    };

    const sync = () => {
      const want = onScreen && !document.hidden && !still();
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

    // The GPU took the context back (rare on phones): fall back to the still frame.
    const lost = (e: Event) => {
      e.preventDefault();
      setFailed(true);
    };
    cv.addEventListener('webglcontextlost', lost);

    // The tunnel scrolls on its own; the others lean with the phone.
    const stopTilt =
      kind === 'tunnel'
        ? () => {}
        : watchTilt((nx, ny) => {
            tx = nx;
            ty = ny;
          }, { compact, area: compact ? el.parentElement ?? el : window });

    if (still()) {
      draw(start + 6000);
    } else {
      sync();
    }

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
      cv.removeEventListener('webglcontextlost', lost);
      stopTilt();
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    };
  }, [kind, compact, failed]);

  if (failed) {
    return (
      <div
        aria-hidden="true"
        className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
        style={{ background: bgCss(kind, color, color2, color3) }}
      />
    );
  }

  return (
    <div
      ref={wrap}
      aria-hidden="true"
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: bgCss(kind, color, color2, color3) }}
    >
      <canvas ref={canvas} className="block h-full w-full opacity-0 transition-opacity duration-700" />
    </div>
  );
}
