import { describe, expect, it } from 'vitest';
import { clientKey, ipBucket, safeEqual } from '../src/lib/auth/crypto';

describe('ipBucket', () => {
  it('păstrează IPv4 și extrage IPv4 din adrese mapate', () => {
    expect(ipBucket('203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('grupează IPv6 pe /64', () => {
    expect(ipBucket('2001:db8:1:2:aaaa::1')).toBe('2001:0db8:0001:0002::/64');
    expect(ipBucket('2001:DB8:1:2:3:4:5:6')).toBe('2001:0db8:0001:0002::/64');
    expect(ipBucket('2001:db8::1')).toBe('2001:0db8:0000:0000::/64');
    expect(ipBucket('fe80::1%eth0')).toBe('fe80:0000:0000:0000::/64');
  });
});

describe('clientKey', () => {
  it('produce un hash stabil, identic în același /64', async () => {
    const a = await clientKey('2001:db8:1:2::1');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await clientKey('2001:db8:1:2:ffff::9')).toBe(a);
    expect(await clientKey('2001:db8:1:3::1')).not.toBe(a);
  });
});

describe('safeEqual', () => {
  it('compară corect șiruri de lungimi diferite', async () => {
    expect(await safeEqual('parola', 'parola')).toBe(true);
    expect(await safeEqual('parola', 'parola2')).toBe(false);
    expect(await safeEqual('', 'x')).toBe(false);
  });
});
