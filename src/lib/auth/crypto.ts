/** Cheia de blocare: IPv4 exact, IPv6 grupat pe prefixul /64 (un client primește de obicei un /64 întreg). */
export function ipBucket(raw: string): string {
  let ip = raw.trim().toLowerCase().replace(/%.*$/, '');
  if (!ip.includes(':')) return ip;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];

  const hasGap = ip.includes('::');
  const [head, tail = ''] = ip.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = hasGap && tail ? tail.split(':') : [];
  const fill = hasGap ? Array<string>(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0') : [];
  const groups = [...headGroups, ...fill, ...tailGroups].map((g) => g.padStart(4, '0'));
  ip = groups.slice(0, 4).join(':');
  return `${ip}::/64`;
}

export async function clientKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`login:${ipBucket(ip)}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Comparație în timp constant (prin hash-uri de lungime egală). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i += 1) diff |= va[i] ^ vb[i];
  return diff === 0;
}
