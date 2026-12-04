import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { authenticationOptions, canChangeLock, registrationOptions } from '../../../lib/auth/webauthn';

/** Opțiunile WebAuthn pentru alegerea cheii de deblocare sau pentru deblocare; provocarea stă într-un cookie semnat. */
export const POST: APIRoute = async (context) => {
  const { request, url, locals } = context;
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.appLock || !locals.profile) return jsonResponse({ error: 'Blocarea aplicației nu este configurată.' }, 503);
  const body = (await request.json().catch(() => null)) as { scop?: unknown } | null;

  try {
    if (body?.scop === 'inregistrare') {
      if (!(await canChangeLock(locals.appLock, context))) return jsonResponse({ error: 'Aplicația este blocată.' }, 423);
      return jsonResponse(await registrationOptions(locals.appLock, context));
    }
    if (body?.scop === 'deblocare') {
      const options = await authenticationOptions(locals.appLock, context);
      return options ? jsonResponse(options) : jsonResponse({ error: 'Nu există o cheie de deblocare pe acest cont.' }, 409);
    }
  } catch (error) {
    console.error('Opțiunile de deblocare nu au putut fi generate', { message: error instanceof Error ? error.message : 'necunoscut' });
    return jsonResponse({ error: 'Operația nu a putut fi efectuată. Încercați din nou.' }, 500);
  }
  return jsonResponse({ error: 'Cerere invalidă.' }, 400);
};
