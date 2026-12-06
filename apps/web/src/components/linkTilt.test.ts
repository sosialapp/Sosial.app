import { describe, expect, it, vi } from 'vitest';
import { askTiltPermission, type TiltPermissionEnv } from './linkTilt';

/** A pretend iPhone: requestPermission answers from a queue; events are dispatched by hand. */
function phone(answers: (('granted' | 'denied') | 'reject')[]) {
  const listeners = new Map<string, Set<(e: Event) => void>>();
  const request = vi.fn(() => {
    const a = answers.shift() ?? 'reject';
    return a === 'reject' ? Promise.reject(new Error('NotAllowedError')) : Promise.resolve(a);
  });
  const granted = vi.fn();
  const needTap = vi.fn();
  const env: TiltPermissionEnv = {
    request,
    on: (t, fn) => (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn),
    off: (t, fn) => listeners.get(t)?.delete(fn),
    granted,
    needTap,
  };
  const fire = (t: string, e: object = {}) => listeners.get(t)?.forEach((fn) => fn(e as Event));
  const touch = (x: number, y: number, x2: number, y2: number) => {
    fire('touchstart', { touches: [{ clientX: x, clientY: y }] });
    fire('touchend', { changedTouches: [{ clientX: x2, clientY: y2 }] });
  };
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return { env, request, granted, needTap, fire, touch, count };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('iOS tilt permission', () => {
  it('starts at once when the visitor already allowed it', async () => {
    const p = phone(['granted']);
    askTiltPermission(p.env);
    await flush();
    expect(p.granted).toHaveBeenCalledOnce();
    expect(p.needTap).toHaveBeenLastCalledWith(null);
    expect(p.count()).toBe(0);
  });

  it('waits for a tap; a scroll does not use up the ask', async () => {
    const p = phone(['reject', 'granted']);
    askTiltPermission(p.env);
    await flush();
    expect(p.needTap).toHaveBeenLastCalledWith(expect.any(Function));
    p.touch(100, 400, 100, 250); // a scroll
    await flush();
    expect(p.request).toHaveBeenCalledTimes(1);
    p.touch(100, 400, 102, 401); // a tap
    await flush();
    expect(p.request).toHaveBeenCalledTimes(2);
    expect(p.granted).toHaveBeenCalledOnce();
    expect(p.needTap).toHaveBeenLastCalledWith(null);
    expect(p.count()).toBe(0);
  });

  it('asks again on the next tap when iOS refused one without asking the visitor', async () => {
    const p = phone(['reject', 'reject', 'granted']);
    askTiltPermission(p.env);
    await flush();
    p.fire('click');
    await flush();
    expect(p.granted).not.toHaveBeenCalled();
    p.fire('click');
    await flush();
    expect(p.request).toHaveBeenCalledTimes(3);
    expect(p.granted).toHaveBeenCalledOnce();
  });

  it('stops asking once the visitor says no', async () => {
    const p = phone(['reject', 'denied']);
    askTiltPermission(p.env);
    await flush();
    p.fire('click');
    await flush();
    expect(p.granted).not.toHaveBeenCalled();
    expect(p.needTap).toHaveBeenLastCalledWith(null);
    p.fire('click');
    await flush();
    expect(p.request).toHaveBeenCalledTimes(2);
  });

  it('a tap through the "Turn on tilt" button asks too, only once at a time', async () => {
    const p = phone(['reject', 'granted']);
    askTiltPermission(p.env);
    await flush();
    const ask = p.needTap.mock.lastCall![0] as () => void;
    ask();
    p.fire('click'); // the same tap reaching the page
    await flush();
    expect(p.request).toHaveBeenCalledTimes(2);
    expect(p.granted).toHaveBeenCalledOnce();
  });

  it('stopping removes every listener', async () => {
    const p = phone(['reject']);
    const stop = askTiltPermission(p.env);
    await flush();
    expect(p.count()).toBe(3);
    stop();
    expect(p.count()).toBe(0);
    expect(p.needTap).toHaveBeenLastCalledWith(null);
  });
});
