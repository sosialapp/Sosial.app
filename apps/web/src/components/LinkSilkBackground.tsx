'use client';

import { useEffect, useRef } from 'react';
import { bgCss } from '@/lib/linkPage';
import { lowPower, watchTilt } from '@/components/linkTilt';

/**
 * The Silk wallpaper: a soft fabric surface that drifts, leans with the
 * phone's gyro (the mouse in the editor) and dents under a finger, like the
 * liquid wallpaper. One procedural fragment shader; the CSS still frame
 * (lib/linkPage bgCss) stays underneath as the fallback.
 *
 * Capped buffer, 30-60fps (60 just after a tilt or touch), one still
 * frame for reduced motion or low-power phones.
 */

const VERT = 'attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}';

const FRAG = `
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
uniform vec3 P;

float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.55;for(int i=0;i<3;i++){s+=a*noise(p);p=p*1.97+vec2(4.1,2.3);a*=.5;}return s;}

vec2 flow(vec2 p){
  float t=T*.09;
  vec2 q=vec2(fbm(p+vec2(0.,t)),fbm(p+vec2(5.2,1.3)-t));
  vec2 r=vec2(fbm(p+1.9*q+vec2(1.7,9.2)+t*.7),fbm(p+1.9*q+vec2(8.3,2.8)-t*.6));
  return p+1.9*r+G*.22;
}
float surface(vec2 uv){
  vec2 p=(uv-.5)*vec2(R.x/max(R.y,1.),1.);
  return fbm(flow(p*1.6));
}

void main(){
  vec2 uv=v;
  vec2 d=uv-P.xy;
  float touch=P.z*exp(-dot(d,d)*55.);
  float h=surface(uv+touch*.035);
  vec2 dh=vec2(dFdx(h),dFdy(h));
  vec3 n=normalize(vec3(-dh*190.,1.));
  float diff=clamp(dot(n,normalize(vec3(-.35,.8,.5))),0.,1.);
  vec3 col=mix(C2*.6,C1,.15+diff*.9);
  col+=pow(diff,5.)*.14;
  col*=.94+.1*h;
  gl_FragColor=vec4(col,1.);
}
`;

const rgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [0, 0, 0];
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255) as [number, number, number];
};

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || lowPower();

function build(gl: WebGLRenderingContext): WebGLProgram | null {
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
    if (process.env.NODE_ENV !== 'production') console.error('[link-silk] shader:', gl.getShaderInfoLog(s));
    return null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERT);
  const fs = shader(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const p = gl.createProgram();
  if (!p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'a');
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

export default function LinkSilkBackground({
  color,
  color2,
  compact = false,
  speed = 1,
  className = '',
}: {
  color: string;
  color2: string;
  /** Inside the editor's phone frame: fill the frame, follow the mouse over it. */
  compact?: boolean;
  /** The page's animation speed (2 = twice as fast). */
  speed?: number;
  /** Extra classes (lp-bg-mobile: hidden where a desktop background takes over). */
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = root.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const gl = cv.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false,
      powerPreference: 'low-power', preserveDrawingBuffer: false,
    }) as WebGLRenderingContext | null;
    if (!gl || !gl.getExtension('OES_standard_derivatives')) {
      if (process.env.NODE_ENV !== 'production') console.warn('[link-silk] webgl or derivatives unavailable');
      return;
    }
    const prog = build(gl);
    if (!prog) return;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);

    const u = (name: string) => gl.getUniformLocation(prog, name);
    const uR = u('R');
    const uT = u('T');
    const uG = u('G');
    const uC1 = u('C1');
    const uC2 = u('C2');
    const uP = u('P');
    gl.uniform3fv(uC1, rgb(color));
    gl.uniform3fv(uC2, rgb(color2));

    let raf = 0;
    let start = performance.now();
    let last = 0;
    let active = start;
    let gx = 0;
    let gy = 0;
    let tx = 0;
    let ty = 0;
    const touch: [number, number, number] = [0.5, 0.5, 0];

    const resize = () => {
      // Layout pixels, not the scaled rect (the editor's phone frame is
      // transform-scaled): the preview must be as sharp as the live page.
      const w = Math.max(1, cv.clientWidth);
      const h = Math.max(1, cv.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.max(0.8, Math.min(dpr, 1.5, Math.sqrt(900_000 / (w * h))));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      if (cw === cv.width && ch === cv.height) return;
      cv.width = cw;
      cv.height = ch;
      gl.viewport(0, 0, cw, ch);
      gl.uniform2f(uR, cw, ch);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    const paint = (now: number) => {
      const t = ((now - start) / 1000) * speed;
      gx += (tx - gx) * 0.07;
      gy += (ty - gy) * 0.07;
      touch[2] *= 0.97;
      gl.uniform1f(uT, t);
      gl.uniform2f(uG, gx, gy);
      gl.uniform3f(uP, touch[0], touch[1], touch[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    if (still()) {
      resize();
      paint(start + 1200);
      return () => ro.disconnect();
    }

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      const fps = now - active < 2500 ? 60 : 30;
      if (now - last < 1000 / fps) return;
      last = now;
      paint(now);
    };
    raf = requestAnimationFrame(tick);

    const area: HTMLElement | Window = compact ? el.parentElement ?? el : window;
    const stopTilt = watchTilt((nx, ny) => {
      tx = nx;
      ty = ny;
      active = performance.now();
    }, { compact, area });

    const at = (e: PointerEvent) => {
      const box = cv.getBoundingClientRect();
      touch[0] = (e.clientX - box.left) / Math.max(1, box.width);
      touch[1] = 1 - (e.clientY - box.top) / Math.max(1, box.height);
      touch[2] = Math.max(touch[2], 0.55);
      active = performance.now();
    };
    const down = (e: PointerEvent) => {
      at(e);
      touch[2] = 1;
    };
    area.addEventListener('pointermove', at as EventListener, { passive: true });
    area.addEventListener('pointerdown', down as EventListener, { passive: true });

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      stopTilt();
      area.removeEventListener('pointermove', at as EventListener);
      area.removeEventListener('pointerdown', down as EventListener);
    };
  }, [color, color2, compact, speed]);

  return (
    <div
      ref={root}
      aria-hidden="true"
      className={`pointer-events-none -z-10 overflow-hidden ${compact ? 'absolute inset-0' : 'fixed inset-0 lp-bg-fixed'}${className ? ` ${className}` : ''}`}
      style={{ background: bgCss('silk', color, color2) }}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
    </div>
  );
}
