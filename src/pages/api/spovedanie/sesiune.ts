import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseDisplayName } from '../../../lib/users/validation';
import { deliverPushQuietly } from '../../../lib/push/service';

const PRIEST_RE = /^[a-z0-9_]+$/;
/** Opțiunile din lista enoriașilor au forma „Nume · ID 123”; orice alt text este un nume extern. */
const ACCOUNT_SUFFIX_RE = /·\s*ID\s+(\d{1,12})$/;
const ATTENDANCE: Record<string, 'prezent' | 'absent' | null> = { prezent: 'prezent', absent: 'absent', neconsemnat: null };
const NOTICE_KINDS = new Set(['intarziere', 'absenta', 'sosire']);
const DELAYS = new Set([5, 10, 15, 30]);
const SEAT_ACTIONS = new Set([...Object.keys(ATTENDANCE), 'inlocuire', 'revenire', 'cheama', 'vazut-chemare', 'vazut-membru', 'ascunde-chemare']);

function value(form: FormData, key: string): string {
  const field = form.get(key);
  return typeof field === 'string' ? field.trim() : '';
}

/**
 * Acțiunile din Spovedanie Live: prezența, înlocuirea și chemarea (preotul, prin `public.can_manage_confession`),
 * anunțurile enoriașului și confirmarea notificărilor (verificate în DB).
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonResponse({ error: 'Formular invalid.' }, 400);
  const action = value(form, 'actiune');
  const priest = value(form, 'preot');
  const slot = value(form, 'interval');
  const seat = Number(value(form, 'loc'));
  const booking = value(form, 'programare');
  const hasSeat = isUuid(slot) && Number.isInteger(seat) && seat >= 1 && seat <= 50;
  if (!PRIEST_RE.test(priest) || (SEAT_ACTIONS.has(action) ? !hasSeat : !isUuid(booking))) {
    return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  }
  const wantsJson = request.headers.get('Accept')?.includes('application/json') ?? false;
  const back = (status: string) => {
    const target = new URL('/spovedanie/live', url);
    target.searchParams.set('preot', priest);
    target.searchParams.set('stare', status);
    target.hash = hasSeat ? `loc-${slot}-${seat}` : 'programarea-mea';
    return new Response(null, { status: 303, headers: { Location: target.toString() } });
  };

  let result: { error: { code?: string } | null };
  if (Object.hasOwn(ATTENDANCE, action)) {
    result = await locals.supabase.rpc('mark_confession_attendance', { p_slot: slot, p_seat: seat, p_status: ATTENDANCE[action] });
  } else if (action === 'inlocuire') {
    const attendee = value(form, 'inlocuitor').replace(/\s+/g, ' ');
    const account = ACCOUNT_SUFFIX_RE.exec(attendee);
    if (account) {
      result = await locals.supabase.rpc('replace_confession_attendee', {
        p_slot: slot, p_seat: seat, p_account: Number(account[1]), p_name: null,
      });
    } else {
      const name = parseDisplayName(attendee);
      if (!name.ok) return wantsJson ? jsonResponse({ error: name.error }, 400) : back('nume-invalid');
      if (!locals.personalData) return personalDataUnavailableResponse();
      result = await locals.supabase.rpc('replace_confession_attendee', {
        p_slot: slot, p_seat: seat, p_account: null, p_name: await locals.personalData.seal('display_name', name.value),
      });
    }
  } else if (action === 'revenire') {
    result = await locals.supabase.rpc('replace_confession_attendee', { p_slot: slot, p_seat: seat, p_account: null, p_name: null });
  } else if (action === 'cheama') {
    result = await locals.supabase.rpc('call_confession_attendee', { p_slot: slot, p_seat: seat });
  } else if (action === 'vazut-chemare') {
    result = await locals.supabase.rpc('mark_confession_call_seen', { p_slot: slot, p_seat: seat });
  } else if (action === 'vazut-membru') {
    result = await locals.supabase.rpc('mark_represented_call_seen', { p_slot: slot, p_seat: seat });
  } else if (action === 'ascunde-chemare') {
    result = await locals.supabase.rpc('hide_confession_call', { p_slot: slot, p_seat: seat });
  } else if (action === 'anunta') {
    const kind = value(form, 'tip');
    const delay = kind === 'intarziere' ? Number(value(form, 'minute')) : null;
    if (!NOTICE_KINDS.has(kind) || (delay !== null && !DELAYS.has(delay))) {
      return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
    }
    result = await locals.supabase.rpc('send_confession_notice', { p_booking: booking, p_kind: kind, p_delay: delay });
  } else if (action === 'vazut') {
    result = await locals.supabase.rpc('mark_confession_notices_seen', { p_booking: booking });
  } else {
    return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    if (wantsJson) {
      if (result.error.code === '22023' && action === 'anunta') {
        return jsonResponse({ error: 'Notificarea nu mai poate fi trimisă pentru această programare.' }, 400);
      }
      return rpcErrorResponse(result.error);
    }
    return back(result.error.code === '42501' ? 'interzis' : result.error.code === '22023' ? 'invalid' : 'eroare');
  }
  if (action === 'cheama') await deliverPushQuietly(locals);
  if (wantsJson) return jsonResponse({ ok: true });
  return back(action === 'anunta' ? 'anuntat' : action === 'cheama' ? 'chemat' : 'salvat');
};
