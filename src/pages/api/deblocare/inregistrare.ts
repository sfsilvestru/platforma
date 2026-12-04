import type { APIRoute } from 'astro';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { canChangeLock, setLockMode, verifyRegistration } from '../../../lib/auth/webauthn';

/** Alege modul de blocare al dispozitivului: cheie WebAuthn verificată sau autentificare la fiecare deschidere. */
export const POST: APIRoute = async (context) => {
  const { request, url, locals } = context;
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const lock = locals.appLock;
  if (!lock || !locals.profile) return jsonResponse({ error: 'Blocarea aplicației nu este configurată.' }, 503);
  const body = (await request.json().catch(() => null)) as { mod?: unknown; raspuns?: unknown; etapa?: unknown; cod?: unknown; mesaj?: unknown } | null;
  if (body?.mod === 'eroare') {
    // Doar codul și mesajul tehnic al browserului, pentru diagnosticare; fără date personale.
    const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[^\w .,:;()/'-]/g, '').slice(0, max) : '');
    console.error('WebAuthn a eșuat în browser', { etapa: text(body.etapa, 20), cod: text(body.cod, 80), mesaj: text(body.mesaj, 200) });
    return jsonResponse({ ok: true });
  }
  if (!(await canChangeLock(lock, context))) return jsonResponse({ error: 'Aplicația este blocată.' }, 423);

  if (body?.mod === 'login') {
    await setLockMode(lock, context, 'login');
    return jsonResponse({ ok: true });
  }
  if (body?.mod !== 'cheie' || !body.raspuns || typeof body.raspuns !== 'object') {
    return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  }
  try {
    if (!(await verifyRegistration(lock, context, body.raspuns as RegistrationResponseJSON))) {
      return jsonResponse({ error: 'Verificarea nu a reușit. Încercați din nou.' }, 400);
    }
  } catch (error) {
    console.error('Cheia de deblocare nu a putut fi salvată', { message: error instanceof Error ? error.message : 'necunoscut' });
    return jsonResponse({ error: 'Operația nu a putut fi efectuată. Încercați din nou.' }, 500);
  }
  await setLockMode(lock, context, 'cheie');
  return jsonResponse({ ok: true });
};
