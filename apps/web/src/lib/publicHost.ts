import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Guard for server-side fetches of user-supplied URLs (remote media
 * and files): the host must resolve only to public addresses, so a URL can't
 * reach localhost, the private network or the cloud metadata service, by an
 * IP literal, an odd IP spelling or a public name that points inside.
 * apps/worker/src/publicHost.ts is the worker's copy; keep them in step.
 */

function v4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // reserved; the rest of 192.0 is public (WordPress.com)
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast and reserved
  );
}

/** True for any address that is not plainly public (unparseable counts as private). */
export function isPrivateIp(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip);
  if (kind !== 6) return true;
  // IPv4-mapped / compatible forms: ::ffff:127.0.0.1, ::ffff:7f00:1
  const mapped = /^::(ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return v4Private(mapped[2]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return v4Private(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (ip === '::' || ip === '::1') return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // multicast
    ip.startsWith('64:ff9b:') || // NAT64 can wrap private v4
    ip.startsWith('2001:db8:')
  );
}

/** Quick check without DNS: names that are never public. */
export function isPrivateHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (isIP(h)) return isPrivateIp(h);
  // Bare numbers and hex (http://2130706433, http://0x7f000001) are IPs to fetch().
  if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/i.test(h)) return true;
  if (!h.includes('.')) return true;
  return /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/.test(h);
}

/** Resolves the host and returns an error message when any address is private, else null. */
export async function publicHostProblem(hostname: string): Promise<string | null> {
  if (isPrivateHostname(hostname)) return 'points at a private address';
  const h = hostname.replace(/^\[|\]$/g, '');
  if (isIP(h)) return null;
  try {
    const addrs = await lookup(h, { all: true, verbatim: true });
    if (!addrs.length) return 'host does not resolve';
    if (addrs.some((a) => isPrivateIp(a.address))) return 'points at a private address';
    return null;
  } catch {
    return 'host does not resolve';
  }
}
