import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function value(form: FormData, key: string): string {
  const field = form.get(key);
  return typeof field === 'string' ? field.trim() : '';
}

function back(url: URL, priest: string, date: string, status: string): Response {
  const target = new URL('/spovedanie', url);
  if (PRIEST_KEYS.has(priest)) target.searchParams.set('preot', priest);
  if (DATE_RE.test(date)) target.searchParams.set('de_la', date);
  target.searchParams.set('stare', status);
  return new Response(null, { status: 303, headers: { Location: target.toString() } });
}

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonResponse({ error: 'Formular invalid.' }, 400);
  const action = value(form, 'actiune');
  const priest = value(form, 'preot');
  const date = value(form, 'de_la');

  if (!PRIEST_KEYS.has(priest) || !DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) {
    return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  }

  let result: { error: { code?: string } | null };
  if (action === 'rezervare-interval') {
    const slot = value(form, 'interval');
    if (!isUuid(slot)) return jsonResponse({ error: 'Interval invalid.' }, 400);
    result = await locals.supabase.rpc('book_first_confession_seat', { p_slot: slot });
  } else if (action === 'rezervare') {
    const slot = value(form, 'interval');
    const seat = Number(value(form, 'loc'));
    if (!isUuid(slot) || !Number.isInteger(seat) || seat < 1 || seat > 50) {
      return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
    }
    result = await locals.supabase.rpc('book_confession_seat', {
      p_slot: slot,
      p_seat_number: seat,
    });
  } else if (action === 'anulare' || action === 'stergere') {
    const booking = value(form, 'programare');
    if (!isUuid(booking)) return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
    result = await locals.supabase.rpc('cancel_confession_booking', { p_booking: booking });
  } else {
    return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    if (result.error.code === '23514') {
      const message = 'Rezervarea trebuie făcută la duhovnicul ales și trebuie să respecte intervalul minim.';
      if (request.headers.get('Accept')?.includes('text/html')) return back(url, priest, date, 'regula');
      return jsonResponse({ error: message }, 409);
    }
    if (result.error.code === '23505' || result.error.code === '23P01') {
      if (request.headers.get('Accept')?.includes('text/html')) return back(url, priest, date, 'ocupat');
      return jsonResponse({ error: 'Intervalul nu mai are locuri disponibile.' }, 409);
    }
    if (request.headers.get('Accept')?.includes('text/html')) return back(url, priest, date, 'eroare');
    return rpcErrorResponse(result.error);
  }
  if (request.headers.get('Accept')?.includes('application/json')) {
    return jsonResponse({ ok: true, message: action === 'rezervare' || action === 'rezervare-interval' ? 'Locul a fost rezervat.' : 'Programarea a fost anulată.' });
  }
  return back(url, priest, date, action === 'stergere' ? 'stearsa' : action === 'anulare' ? 'anulare' : 'rezervare');
};