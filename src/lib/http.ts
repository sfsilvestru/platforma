const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Verificare explicită de origine pentru endpointurile care modifică date (completează `security.checkOrigin`). */
export function isSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('Origin');
  return origin !== null && origin === url.origin;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Traduce codurile de eroare PostgreSQL emise de funcțiile RPC în statusuri HTTP, fără a expune detalii interne. */
export function rpcErrorResponse(error: { code?: string } | null): Response {
  if (error?.code === '42501') return jsonResponse({ error: 'Nu aveți permisiunea pentru această acțiune.' }, 403);
  if (error?.code === '22023') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (error?.code === '23505') {
    return jsonResponse({ error: 'Numele vizual, e-mailul sau telefonul este deja folosit de alt cont.' }, 409);
  }
  if (error?.code === '23514') return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  if (error?.code === '54000') return jsonResponse({ error: 'Limita de trimitere a fost atinsă. Încercați mai târziu.' }, 429);
  if (error?.code === '55000') {
    return jsonResponse({ error: 'Datele personale existente trebuie criptate întâi din consola developer (tabul „Date personale”).' }, 503);
  }
  console.error('Eroare RPC', { code: error?.code });
  return jsonResponse({ error: 'Operația nu a putut fi efectuată. Încercați din nou.' }, 500);
}

export function personalDataUnavailableResponse(): Response {
  console.error('PERSONAL_DATA_ENCRYPTION_KEY lipsește: datele personale nu pot fi salvate.');
  return jsonResponse({ error: 'Criptarea datelor personale nu este configurată. Contactați developerul.' }, 503);
}
