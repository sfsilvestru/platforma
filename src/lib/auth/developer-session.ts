// Sesiune de urgență pentru developer, semnată de Worker (HMAC-SHA256), folosită doar când baza de date
// sau Supabase Auth nu sunt disponibile la autentificare. Nu dă acces la scrieri (mod doar citire).

export const DEVELOPER_SESSION_COOKIE = 'sf_dev_urgenta';
export const DEVELOPER_SESSION_TTL_SECONDS = 4 * 60 * 60;

interface Payload {
  v: 1;
  sub: 'developer';
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Cheia derivă din credențialele developerului: schimbarea lor invalidează sesiunile existente. */
async function signingKey(username: string, password: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest('SHA-256', encoder.encode(`sesiune-developer\u0000${username}\u0000${password}`));
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createDeveloperSessionToken(
  credentials: { username: string; password: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const payload: Payload = { v: 1, sub: 'developer', iat: nowSeconds, exp: nowSeconds + DEVELOPER_SESSION_TTL_SECONDS };
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const key = await signingKey(credentials.username, credentials.password);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${base64url(signature)}`;
}

export async function verifyDeveloperSessionToken(
  token: string | undefined,
  credentials: { username: string; password: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!token || token.length > 512) return false;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return false;

  const signatureBytes = fromBase64url(signature);
  const bodyBytes = fromBase64url(body);
  if (!signatureBytes || !bodyBytes) return false;

  const key = await signingKey(credentials.username, credentials.password);
  if (!(await crypto.subtle.verify('HMAC', key, signatureBytes, encoder.encode(body)))) return false;

  try {
    const payload = JSON.parse(new TextDecoder().decode(bodyBytes)) as Partial<Payload>;
    return (
      payload.v === 1 &&
      payload.sub === 'developer' &&
      typeof payload.exp === 'number' &&
      typeof payload.iat === 'number' &&
      payload.iat <= nowSeconds + 60 &&
      payload.exp > nowSeconds
    );
  } catch {
    return false;
  }
}
