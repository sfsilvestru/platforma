import { describe, expect, it } from 'vitest';
import {
  confessionTopic,
  issueRealtimeToken,
  realtimeSignerFromEnv,
  REALTIME_TOKEN_TTL_SECONDS,
  websocketOrigin,
} from '../src/lib/realtime/token';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

describe('tokenuri Realtime', () => {
  it('semnează ES256 cu cheia JWK și kid-ul ei, verificabil cu cheia publică', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.privateKey)), kid: 'cheie-test' };
    const signer = await realtimeSignerFromEnv(JSON.stringify(jwk));
    expect(signer?.algorithm).toBe('ES256');

    const now = Date.UTC(2026, 11, 4, 12);
    const { token, expiresAt } = await issueRealtimeToken(signer!, [confessionTopic('alexandru_gherasim')], now);
    const [header, claims, signature] = token.split('.');
    expect(decode(header)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'cheie-test' });
    expect(decode(claims)).toEqual({
      iss: 'platforma-sfantul-silvestru',
      role: 'anon',
      iat: now / 1000,
      exp: now / 1000 + REALTIME_TOKEN_TTL_SECONDS,
      canale: ['spovedanie:alexandru_gherasim'],
    });
    expect(expiresAt).toBe(now + REALTIME_TOKEN_TTL_SECONDS * 1000);
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.publicKey,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
  });

  it('acceptă secretul JWT vechi (HS256)', async () => {
    const secret = 'secret-jwt-vechi-de-test-0123456789abcdef';
    const signer = await realtimeSignerFromEnv(secret);
    expect(signer?.algorithm).toBe('HS256');
    const { token } = await issueRealtimeToken(signer!, ['spovedanie:x']);
    const [header, claims, signature] = token.split('.');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    expect(await crypto.subtle.verify('HMAC', key, Buffer.from(signature, 'base64url'), new TextEncoder().encode(`${header}.${claims}`))).toBe(true);
  });

  it('refuză cheile lipsă sau invalide', async () => {
    expect(await realtimeSignerFromEnv(undefined)).toBeNull();
    expect(await realtimeSignerFromEnv('scurt')).toBeNull();
    expect(await realtimeSignerFromEnv('{"kty":"EC","crv":"P-256"}')).toBeNull();
    expect(await realtimeSignerFromEnv('{nu este json')).toBeNull();
  });

  it('folosește websocket securizat către proiectul Supabase', () => {
    expect(websocketOrigin('https://abcdef.supabase.co')).toBe('wss://abcdef.supabase.co');
  });
});
