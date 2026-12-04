// Tokenuri de scurtă durată pentru Supabase Realtime (varianta C): emise de Worker, doar pentru ascultarea unor canale.
// Rolul `anon` nu dă acces la tabele (ca și cheia publică); dreptul de ascultare vine din revendicarea `canale`, verificată
// de politica RLS de pe `realtime.messages` (public.realtime_topic_allowed).
const encoder = new TextEncoder();

export const REALTIME_ISSUER = 'platforma-sfantul-silvestru';
export const REALTIME_TOKEN_TTL_SECONDS = 10 * 60;
export const REALTIME_EVENT = 'schimbare';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const encodeJson = (value: unknown) => toBase64Url(encoder.encode(JSON.stringify(value)));

export interface RealtimeSigner {
  readonly algorithm: 'ES256' | 'HS256';
  sign(claims: Record<string, unknown>): Promise<string>;
}

interface PrivateJwk extends JsonWebKey {
  kid?: string;
}

/**
 * `REALTIME_JWT_KEY`: cheia privată ES256 (JWK, cu `kid`) importată în Supabase ca cheie de semnare suplimentară,
 * sau secretul JWT vechi (HS256) al proiectului. Null dacă lipsește sau este invalidă.
 */
export async function realtimeSignerFromEnv(raw?: string): Promise<RealtimeSigner | null> {
  const value = raw?.trim();
  if (!value) return null;
  try {
    if (value.startsWith('{')) {
      const jwk = JSON.parse(value) as PrivateJwk;
      if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y || !jwk.kid) return null;
      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign'],
      );
      const header = encodeJson({ alg: 'ES256', typ: 'JWT', kid: jwk.kid });
      return {
        algorithm: 'ES256',
        async sign(claims) {
          const unsigned = `${header}.${encodeJson(claims)}`;
          const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned));
          return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
        },
      };
    }
    if (value.length < 32) return null;
    const key = await crypto.subtle.importKey('raw', encoder.encode(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const header = encodeJson({ alg: 'HS256', typ: 'JWT' });
    return {
      algorithm: 'HS256',
      async sign(claims) {
        const unsigned = `${header}.${encodeJson(claims)}`;
        const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(unsigned));
        return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
      },
    };
  } catch {
    return null;
  }
}

export function confessionTopic(priestKey: string): string {
  return `spovedanie:${priestKey}`;
}

export interface RealtimeToken {
  token: string;
  /** Milisecunde (epoch). */
  expiresAt: number;
}

export async function issueRealtimeToken(signer: RealtimeSigner, topics: string[], now = Date.now()): Promise<RealtimeToken> {
  const iat = Math.floor(now / 1000);
  const exp = iat + REALTIME_TOKEN_TTL_SECONDS;
  const token = await signer.sign({ iss: REALTIME_ISSUER, role: 'anon', iat, exp, canale: topics });
  return { token, expiresAt: exp * 1000 };
}

export interface RealtimeConfig {
  /** URL-ul proiectului Supabase (https). */
  url: string;
  /** Cheia publică (publishable); identifică proiectul, nu dă acces la date. */
  apiKey: string;
  signer: RealtimeSigner;
}

export function websocketOrigin(url: string): string {
  const parsed = new URL(url);
  return `wss://${parsed.host}`;
}

/** Directiva CSP pentru paginile cu actualizări live; null dacă Realtime nu este configurat. */
export function realtimeConnectSrc(locals: App.Locals): `connect-src ${string}` | null {
  if (!locals.realtime || locals.readOnly) return null;
  return `connect-src ${websocketOrigin(locals.realtime.url)}`;
}
