import { describe, expect, it } from 'vitest';
import { isPrivateHostname, isPrivateIp, publicHostProblem } from './publicHost';

describe('isPrivateIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '192.0.0.8', '192.0.2.1', '::ffff:192.0.0.8', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '[::1]', 'nonsense',
  ])('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.0.66.5', '192.0.78.9', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPrivateIp(ip)).toBe(false),
  );
});

describe('isPrivateHostname', () => {
  it.each(['localhost', 'api.localhost', 'db.internal', 'printer.local', '2130706433', '0x7f000001', '127.1', 'intranet', ''])(
    'blocks %s',
    (h) => expect(isPrivateHostname(h)).toBe(true),
  );
  it.each(['example.com', 'hooks.slack.com', '8.8.8.8'])('allows %s', (h) => expect(isPrivateHostname(h)).toBe(false));
});

describe('publicHostProblem', () => {
  it('blocks literals without DNS', async () => {
    expect(await publicHostProblem('169.254.169.254')).toBeTruthy();
    expect(await publicHostProblem('[::1]')).toBeTruthy();
  });
  it('allows a public literal', async () => {
    expect(await publicHostProblem('8.8.8.8')).toBeNull();
  });
});
