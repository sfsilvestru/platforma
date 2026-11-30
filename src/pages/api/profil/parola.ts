import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { MAX_PASSWORD_LENGTH, passwordProblem } from '../../../lib/users/validation';

function back(url: URL, state: string): Response {
  const target = new URL('/profil/securitate', url);
  target.searchParams.set('stare', state);
  return new Response(null, { status: 303, headers: { Location: target.toString() } });
}

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonResponse({ error: 'Formular invalid.' }, 400);
  const currentPassword = form.get('parola_curenta');
  const newPassword = form.get('parola_noua');
  const confirmation = form.get('confirmare');
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > MAX_PASSWORD_LENGTH
    || typeof newPassword !== 'string' || typeof confirmation !== 'string') {
    return back(url, 'date-invalide');
  }
  if (newPassword !== confirmation) return back(url, 'nepotrivita');
  if (newPassword === currentPassword) return back(url, 'identica');
  const problem = passwordProblem(newPassword);
  if (problem) return back(url, 'politica');

  const result = await locals.auth.changePassword(currentPassword, newPassword);
  if (result === 'invalid') return back(url, 'parola-curenta');
  if (result === 'unavailable') return back(url, 'indisponibil');
  if (request.headers.get('Accept')?.includes('application/json')) {
    return jsonResponse({ ok: true, message: 'Parola a fost schimbată.' });
  }
  return back(url, 'actualizata');
};