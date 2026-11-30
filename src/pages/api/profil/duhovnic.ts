import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse } from '../../../lib/http';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonResponse({ error: 'Formular invalid.' }, 400);
  const priest = form.get('duhovnic');
  if (typeof priest !== 'string' || !PRIEST_KEYS.has(priest)) {
    return jsonResponse({ error: 'Alegerea duhovnicului nu este validă.' }, 400);
  }

  const { data, error } = await locals.supabase.rpc('set_confession_priest', { p_priest_key: priest });
  if (error) {
    const status = error.code === '42501' ? 403 : error.code === '22023' ? 400 : 500;
    return jsonResponse({ error: status === 403 ? 'Nu aveți permisiunea pentru această acțiune.' : 'Duhovnicul nu a putut fi actualizat.' }, status);
  }

  const cancelledBookings = Number(data) || 0;
  if (request.headers.get('Accept')?.includes('application/json')) {
    return jsonResponse({ ok: true, cancelledBookings });
  }
  const target = new URL('/profil', url);
  target.searchParams.set('stare', 'salvat');
  target.searchParams.set('anulate', String(cancelledBookings));
  return new Response(null, { status: 303, headers: { Location: target.toString() } });
};