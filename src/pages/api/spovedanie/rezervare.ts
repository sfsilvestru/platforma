import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import { parseAccountChoice, sendConfessionNotifications } from '../../../lib/confession/notifications';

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

  const slot = value(form, 'interval');
  const seat = Number(value(form, 'loc'));
  const validSeat = isUuid(slot) && Number.isInteger(seat) && seat >= 1 && seat <= 50;
  const booking = value(form, 'programare');
  const invalid = () => jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  const wantsJson = request.headers.get('Accept')?.includes('application/json') ?? false;

  let result: { data?: unknown; error: { code?: string } | null };
  let message = 'Programarea a fost anulată.';
  const conflicts: Record<string, string> = {
    '23514': 'Rezervarea trebuie făcută la duhovnicul ales și trebuie să respecte intervalul minim.',
    '23505': 'Intervalul nu mai are locuri disponibile.',
    '23P01': 'Intervalul nu mai are locuri disponibile.',
  };
  if (action === 'rezervare-interval') {
    if (!isUuid(slot)) return jsonResponse({ error: 'Interval invalid.' }, 400);
    result = await locals.supabase.rpc('book_first_confession_seat', { p_slot: slot });
    message = 'Locul a fost rezervat.';
  } else if (action === 'rezervare') {
    const member = value(form, 'membru');
    if (!validSeat || (member !== '' && member !== 'personal' && !isUuid(member))) return invalid();
    result = isUuid(member)
      ? await locals.supabase.rpc('book_confession_seat_for', { p_profile: member, p_slot: slot, p_seat: seat })
      : await locals.supabase.rpc('book_confession_seat', { p_slot: slot, p_seat_number: seat });
    message = 'Locul a fost rezervat.';
  } else if (action === 'schimba-titular') {
    const holder = value(form, 'titular');
    if (!isUuid(booking) || (holder !== 'personal' && !isUuid(holder))) return invalid();
    result = await locals.supabase.rpc('change_confession_booking_holder', {
      p_booking: booking,
      p_profile: holder === 'personal' ? null : holder,
    });
    message = 'Titularul locului a fost schimbat.';
    conflicts['23505'] = 'Persoana aleasă are deja un loc în această sesiune.';
  } else if (action === 'anulare' || action === 'stergere') {
    if (!isUuid(booking)) return invalid();
    result = await locals.supabase.rpc('cancel_confession_booking', { p_booking: booking });
  } else if (action === 'preot-programeaza' || action === 'preot-anuleaza') {
    if (action === 'preot-programeaza') {
      const account = parseAccountChoice(value(form, 'enorias'));
      if (!validSeat || account === null) return jsonResponse({ error: 'Alegeți enoriașul din listă sau introduceți ID-ul contului.' }, 400);
      result = await locals.supabase.rpc('manager_assign_confession_seat_now', { p_slot: slot, p_seat: seat, p_account: account });
      conflicts['23514'] = 'Enoriașul are ales alt duhovnic.';
      conflicts['23505'] = 'Enoriașul are deja un loc în această sesiune.';
      conflicts['22023'] = 'Enoriașul nu a fost găsit sau locul nu mai poate fi modificat.';
    } else {
      if (!isUuid(booking)) return invalid();
      result = await locals.supabase.rpc('manager_cancel_confession_booking_now', { p_booking: booking });
      conflicts['22023'] = 'Programarea nu mai poate fi modificată.';
    }
    if (!result.error) {
      const direct = result.data === true;
      if (direct) {
        const sent = await sendConfessionNotifications(locals, url.origin, priest);
        if (sent === 'neconfigurat' || 'error' in sent) console.error('Notificarea programării a rămas în coadă');
      }
      message = `${action === 'preot-programeaza' ? 'Programarea a fost salvată.' : 'Programarea a fost anulată.'} ${direct
        ? 'Enoriașii afectați au fost notificați.'
        : 'Enoriașii vor fi notificați la confirmarea editării în curs.'}`;
    }
  } else if (action === 'dezvoltator-programeaza') {
    // Corecturi directe ale developerului (verificat în DB), inclusiv pe locuri trecute; fără notificări.
    const account = parseAccountChoice(value(form, 'enorias'));
    if (!validSeat || account === null) return jsonResponse({ error: 'Alegeți enoriașul din listă sau introduceți ID-ul contului.' }, 400);
    result = await locals.supabase.rpc('developer_set_confession_booking', { p_slot: slot, p_seat: seat, p_account: account });
    message = 'Programarea a fost corectată.';
    conflicts['23514'] = 'Enoriașul are ales alt duhovnic.';
    conflicts['23505'] = 'Enoriașul are deja un loc în această sesiune.';
    conflicts['22023'] = 'Enoriașul nu a fost găsit.';
  } else if (action === 'dezvoltator-sterge') {
    if (!isUuid(booking)) return invalid();
    result = await locals.supabase.rpc('developer_delete_confession_booking', { p_booking: booking });
    message = 'Programarea a fost ștearsă.';
  } else if (action === 'dezvoltator-prezenta') {
    const status = value(form, 'stare');
    if (!validSeat || !['prezent', 'absent', 'neconsemnat'].includes(status)) return invalid();
    if (!locals.profile?.is_developer) return jsonResponse({ error: 'Nu aveți permisiunea pentru această acțiune.' }, 403);
    result = await locals.supabase.rpc('mark_confession_attendance', {
      p_slot: slot, p_seat: seat, p_status: status === 'neconsemnat' ? null : status,
    });
    message = 'Prezența a fost corectată.';
  } else {
    return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    const conflict = result.error.code ? conflicts[result.error.code] : undefined;
    if (!wantsJson) {
      return back(url, priest, date, result.error.code === '23514' ? 'regula' : conflict ? 'ocupat' : 'eroare');
    }
    if (conflict) return jsonResponse({ error: conflict }, result.error.code === '22023' ? 400 : 409);
    return rpcErrorResponse(result.error);
  }
  if (wantsJson) return jsonResponse({ ok: true, message });
  return back(url, priest, date, action === 'stergere' ? 'stearsa' : action === 'anulare' || action === 'preot-anuleaza' ? 'anulare' : 'rezervare');
};