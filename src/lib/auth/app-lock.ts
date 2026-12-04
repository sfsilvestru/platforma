// Blocarea aplicației: cookie-uri semnate HMAC (cheia derivată din secretul Workerului `APP_LOCK_KEY`).
// `blocare` = modul ales pe dispozitiv pentru un profil; `deblocat` = deblocare recentă, reînnoită la fiecare cerere.
export const LOCK_COOKIE = 'blocare';
export const UNLOCK_COOKIE = 'deblocat';
export const CHALLENGE_COOKIE = 'deblocare-provocare';
export const UNLOCK_TTL_SECONDS = 5 * 60;
export const CHALLENGE_TTL_SECONDS = 3 * 60;
export const LOCK_COOKIE_MAX_AGE = 400 * 24 * 3600;
export const MIN_LOCK_KEY_LENGTH = 32;

/** `cheie` = amprentă, față sau codul telefonului (WebAuthn); `login` = autentificare la fiecare deschidere. */
export type LockMode = 'cheie' | 'login';
export type ChallengePurpose = 'inregistrare' | 'deblocare';

export interface AppLock {
  lockValue(profileId: string, mode: LockMode): Promise<string>;
  readLock(value: string | undefined, profileId: string): Promise<LockMode | null>;
  unlockValue(now?: number): Promise<string>;
  isUnlocked(value: string | undefined, now?: number): Promise<boolean>;
  challengeValue(challenge: string, purpose: ChallengePurpose, profileId: string, now?: number): Promise<string>;
  readChallenge(value: string | undefined, purpose: ChallengePurpose, profileId: string, now?: number): Promise<string | null>;
}

const encoder = new TextEncoder();
const PART_RE = /^[A-Za-z0-9_-]+$/;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('platforma-sfantul-silvestru/blocare'), info: encoder.encode('cookie-v1') },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

export function createAppLock(secret: string): AppLock | null {
  if (!secret || secret.trim().length < MIN_LOCK_KEY_LENGTH) return null;
  let key: Promise<CryptoKey> | undefined;
  const getKey = () => (key ??= deriveKey(secret.trim()));

  async function sign(parts: string[]): Promise<string> {
    const payload = ['v1', ...parts].join('.');
    const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await getKey(), encoder.encode(payload)));
    return `${payload}.${toBase64Url(signature)}`;
  }

  async function verify(value: string | undefined, length: number): Promise<string[] | null> {
    if (!value || value.length > 600) return null;
    const parts = value.split('.');
    if (parts.length !== length + 2 || parts[0] !== 'v1' || !parts.every((part) => PART_RE.test(part))) return null;
    const signature = parts.pop()!;
    try {
      const valid = await crypto.subtle.verify('HMAC', await getKey(), fromBase64Url(signature), encoder.encode(parts.join('.')));
      return valid ? parts.slice(1) : null;
    } catch {
      return null;
    }
  }

  const seconds = (now: number) => Math.floor(now / 1000);

  return {
    lockValue: (profileId, mode) => sign([profileId, mode]),
    async readLock(value, profileId) {
      const parts = await verify(value, 2);
      if (!parts || parts[0] !== profileId) return null;
      return parts[1] === 'cheie' || parts[1] === 'login' ? parts[1] : null;
    },
    unlockValue: (now = Date.now()) => sign([String(seconds(now) + UNLOCK_TTL_SECONDS)]),
    async isUnlocked(value, now = Date.now()) {
      const parts = await verify(value, 1);
      return parts !== null && Number(parts[0]) > seconds(now);
    },
    challengeValue: (challenge, purpose, profileId, now = Date.now()) =>
      sign([challenge, purpose, profileId, String(seconds(now) + CHALLENGE_TTL_SECONDS)]),
    async readChallenge(value, purpose, profileId, now = Date.now()) {
      const parts = await verify(value, 4);
      if (!parts || parts[1] !== purpose || parts[2] !== profileId || Number(parts[3]) <= seconds(now)) return null;
      return parts[0];
    },
  };
}

/** Destinația după deblocare: doar o cale locală (fără redirecționări deschise). */
export function safeReturnPath(raw: string | null | undefined, fallback = '/bun-venit'): string {
  if (!raw || raw.length > 500 || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback;
  if (raw === '/deblocare' || raw.startsWith('/deblocare/') || raw.startsWith('/deblocare?') || raw.startsWith('/api/')) return fallback;
  return raw;
}

/** Rutele care rămân accesibile cât aplicația este blocată. */
export function isLockExemptPath(path: string): boolean {
  return path === '/deblocare' || path.startsWith('/deblocare/') || path.startsWith('/api/deblocare/') || path === '/api/auth/logout';
}

export const LOCK_COOKIE_OPTIONS = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;
