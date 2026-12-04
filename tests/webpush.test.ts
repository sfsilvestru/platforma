import { describe, expect, it } from 'vitest';
import {
  encryptPushPayload,
  fromBase64Url,
  parsePushSubscription,
  sendWebPush,
  toBase64Url,
  vapidAuthorization,
  vapidFromEnv,
} from '../src/lib/push/webpush';

// RFC 8291, anexa A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  senderPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  receiverPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  message:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

async function vapidPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  return { publicKey: toBase64Url(raw), privateKey: jwk.d as string, verifyKey: pair.publicKey };
}

describe('Web Push', () => {
  it('reproduce vectorul de test din RFC 8291', async () => {
    const encrypted = await encryptPushPayload(
      { p256dh: RFC.receiverPublic, auth: RFC.auth },
      new TextEncoder().encode(RFC.plaintext),
      { salt: fromBase64Url(RFC.salt), senderPublicKey: RFC.senderPublic, senderPrivateKey: RFC.senderPrivate },
    );
    expect(toBase64Url(encrypted)).toBe(RFC.message);
    expect(toBase64Url(encrypted.slice(21, 86))).toBe(RFC.senderPublic);
  });

  it('semnează antetul VAPID cu cheia privată', async () => {
    const pair = await vapidPair();
    const vapid = vapidFromEnv(pair.publicKey, pair.privateKey, 'mailto:parohie@example.test');
    expect(vapid).not.toBeNull();
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid!, Date.UTC(2026, 0, 1));
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    expect(match?.[4]).toBe(pair.publicKey);
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(match![2])));
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: Date.UTC(2026, 0, 1) / 1000 + 43200, sub: 'mailto:parohie@example.test' });
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.verifyKey,
      fromBase64Url(match![3]),
      new TextEncoder().encode(`${match![1]}.${match![2]}`),
    );
    expect(valid).toBe(true);
  });

  it('refuză cheile VAPID incomplete sau invalide', () => {
    expect(vapidFromEnv(undefined, 'x', 'mailto:a@b.ro')).toBeNull();
    expect(vapidFromEnv(RFC.senderPublic, 'scurt', 'mailto:a@b.ro')).toBeNull();
    expect(vapidFromEnv(RFC.senderPublic, RFC.senderPrivate, 'parohie')).toBeNull();
    expect(vapidFromEnv(RFC.senderPublic, RFC.senderPrivate, 'https://parohie.example.test')).not.toBeNull();
  });

  it('acceptă doar abonamente la serviciile de push cunoscute', () => {
    const keys = { p256dh: RFC.receiverPublic, auth: RFC.auth };
    expect(parsePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys })).toMatchObject({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    });
    expect(parsePushSubscription({ endpoint: 'https://web.push.apple.com/QGx', keys })).not.toBeNull();
    expect(parsePushSubscription({ endpoint: 'https://exemplu.test/push', keys })).toBeNull();
    expect(parsePushSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys })).toBeNull();
    expect(parsePushSubscription({ endpoint: 'https://fcm.googleapis.com.exemplu.test/x', keys })).toBeNull();
    expect(parsePushSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { ...keys, auth: 'AAAA' } })).toBeNull();
    expect(parsePushSubscription({ endpoint: `https://fcm.googleapis.com/${'a'.repeat(600)}`, keys })).toBeNull();
  });

  it('raportează abonamentele expirate', async () => {
    const pair = await vapidPair();
    const vapid = vapidFromEnv(pair.publicKey, pair.privateKey, 'mailto:parohie@example.test')!;
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: RFC.receiverPublic, auth: RFC.auth };
    const requests: RequestInit[] = [];
    const respond = (status: number) => (async (_url: unknown, init?: RequestInit) => {
      requests.push(init!);
      return new Response(null, { status });
    }) as typeof fetch;
    const options = { ttlSeconds: 60, urgency: 'high' as const, topic: 'chemare' };
    expect(await sendWebPush(subscription, '{}', vapid, options, respond(201))).toBe('trimis');
    expect(await sendWebPush(subscription, '{}', vapid, options, respond(410))).toBe('expirat');
    expect(await sendWebPush(subscription, '{}', vapid, options, respond(500))).toBe('eroare');
    expect(requests[0].headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '60', Urgency: 'high', Topic: 'chemare' });
  });
});
