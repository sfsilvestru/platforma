import type { APIRoute } from 'astro';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { LOCK_COOKIE, LOCK_COOKIE_OPTIONS, UNLOCK_COOKIE, UNLOCK_TTL_SECONDS } from '../../../lib/auth/app-lock';
import { setLockMode, verifyAuthentication } from '../../../lib/auth/webauthn';

/** Deblochează dispozitivul după verificarea amprentei, feței sau codului telefonului. */
export const POST: APIRoute = async (context) => {
  const { request, url, locals, cookies } = context;
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const lock = locals.appLock;
  if (!lock || !locals.profile) return jsonResponse({ error: 'Blocarea aplicației nu este configurată.' }, 503);
  const body = (await request.json().catch(() => null)) as { raspuns?: unknown; activeaza?: unknown } | null;
  if (!body?.raspuns || typeof body.raspuns !== 'object') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  try {
    if (!(await verifyAuthentication(lock, context, body.raspuns as AuthenticationResponseJSON))) {
      return jsonResponse({ error: 'Verificarea nu a reușit. Încercați din nou.' }, 400);
    }
  } catch (error) {
    console.error('Deblocarea nu a putut fi verificată', { message: error instanceof Error ? error.message : 'necunoscut' });
    return jsonResponse({ error: 'Operația nu a putut fi efectuată. Încercați din nou.' }, 500);
  }
  // Cheie deja înregistrată pe telefon, dar fără modul de blocare ales pe acest dispozitiv (de ex. cookie-uri șterse).
  if (body.activeaza === true && !(await lock.readLock(cookies.get(LOCK_COOKIE)?.value, locals.profile.id))) {
    await setLockMode(lock, context, 'cheie');
    return jsonResponse({ ok: true });
  }
  cookies.set(UNLOCK_COOKIE, await lock.unlockValue(), { ...LOCK_COOKIE_OPTIONS, maxAge: UNLOCK_TTL_SECONDS });
  return jsonResponse({ ok: true });
};
