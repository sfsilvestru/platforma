// Web Push fără dependențe: criptarea mesajului (RFC 8291, aes128gcm din RFC 8188) și autentificarea VAPID (RFC 8292).
const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Valoare base64url invalidă.');
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

function ecJwk(publicKey: Uint8Array, privateKey?: string): JsonWebKey {
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error('Cheie publică P-256 invalidă.');
  return {
    kty: 'EC',
    crv: 'P-256',
    x: toBase64Url(publicKey.slice(1, 33)),
    y: toBase64Url(publicKey.slice(33, 65)),
    ...(privateKey ? { d: privateKey } : {}),
  };
}

export interface PushKeys {
  /** Cheia publică P-256 a browserului (65 de octeți, base64url). */
  p256dh: string;
  /** Secretul de autentificare al browserului (16 octeți, base64url). */
  auth: string;
}

export interface PushSubscriptionData extends PushKeys {
  endpoint: string;
}

/** Doar pentru testele cu vectorii din RFC 8291: cheia expeditorului și sarea sunt altfel aleatoare. */
export interface FixedEncryptionInputs {
  salt: Uint8Array<ArrayBuffer>;
  senderPublicKey: string;
  senderPrivateKey: string;
}

export async function encryptPushPayload(
  keys: PushKeys,
  payload: Uint8Array<ArrayBuffer>,
  fixed?: FixedEncryptionInputs,
): Promise<Uint8Array<ArrayBuffer>> {
  const receiverPublic = fromBase64Url(keys.p256dh);
  const authSecret = fromBase64Url(keys.auth);
  if (authSecret.length !== 16) throw new Error('Secret de autentificare invalid.');
  const receiverKey = await crypto.subtle.importKey(
    'jwk',
    ecJwk(receiverPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  let senderPrivate: CryptoKey;
  let senderPublic: Uint8Array<ArrayBuffer>;
  if (fixed) {
    senderPublic = fromBase64Url(fixed.senderPublicKey);
    senderPrivate = await crypto.subtle.importKey(
      'jwk',
      ecJwk(senderPublic, fixed.senderPrivateKey),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    senderPrivate = pair.privateKey;
    senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
  }
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));

  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, senderPrivate, 256),
  );
  const keyInfo = concat(encoder.encode('WebPush: info\0'), receiverPublic, senderPublic);
  const ikm = await hkdf(authSecret, sharedSecret, keyInfo, 32);
  const contentKey = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  // O singură înregistrare: textul, apoi delimitatorul 0x02 al ultimei înregistrări, fără umplutură.
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, concat(payload, new Uint8Array([2]))),
  );

  const header = new Uint8Array(16 + 4 + 1 + senderPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = senderPublic.length;
  header.set(senderPublic, 21);
  return concat(header, ciphertext);
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  /** `mailto:` sau `https:`; serviciul de push îl folosește pentru a contacta operatorul. */
  subject: string;
}

/** Validează cheile VAPID din secretele Workerului; null dacă lipsesc sau sunt invalide. */
export function vapidFromEnv(publicKey?: string, privateKey?: string, subject?: string): VapidKeys | null {
  if (!publicKey || !privateKey || !subject) return null;
  try {
    const pub = fromBase64Url(publicKey.trim());
    const priv = fromBase64Url(privateKey.trim());
    if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return null;
  } catch {
    return null;
  }
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject.trim())) return null;
  return { publicKey: publicKey.trim(), privateKey: privateKey.trim(), subject: subject.trim() };
}

export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64Url(
    encoder.encode(
      JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: vapid.subject }),
    ),
  );
  const unsigned = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    'jwk',
    ecJwk(fromBase64Url(vapid.publicKey), vapid.privateKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  // WebCrypto întoarce semnătura în formatul r||s cerut de JWS.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
}

/** Serviciile de push ale browserelor; alte adrese sunt refuzate (Workerul nu trimite cereri oriunde). */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];
export const MAX_ENDPOINT_LENGTH = 500;

export function parsePushSubscription(input: unknown): PushSubscriptionData | null {
  if (!input || typeof input !== 'object') return null;
  const { endpoint, keys } = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH) return null;
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!PUSH_HOSTS.includes(host) && !PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
  try {
    const p256dh = fromBase64Url(keys.p256dh);
    const auth = fromBase64Url(keys.auth);
    if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  } catch {
    return null;
  }
  return { endpoint: url.toString(), p256dh: keys.p256dh, auth: keys.auth };
}

export interface PushOptions {
  ttlSeconds: number;
  urgency: 'very-low' | 'low' | 'normal' | 'high';
  /** Un mesaj nou cu același subiect îl înlocuiește pe cel încă nelivrat. */
  topic?: string;
}

export type PushOutcome = 'trimis' | 'expirat' | 'eroare';

export async function sendWebPush(
  subscription: PushSubscriptionData,
  payload: string,
  vapid: VapidKeys,
  options: PushOptions,
  fetcher: typeof fetch = fetch,
): Promise<PushOutcome> {
  const body = await encryptPushPayload(subscription, encoder.encode(payload));
  const response = await fetcher(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(subscription.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(options.ttlSeconds),
      Urgency: options.urgency,
      ...(options.topic ? { Topic: options.topic } : {}),
    },
    body,
  });
  if (response.ok) return 'trimis';
  // 404/410: abonamentul nu mai există și trebuie șters.
  return response.status === 404 || response.status === 410 ? 'expirat' : 'eroare';
}
