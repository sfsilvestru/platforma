import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function value(form: FormData, key: string): string {
  const field = form.get(key);
  return typeof field === 'string' ? field.trim() : '';
}

function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validLocalDateTime(value: string): boolean {
  if (!LOCAL_DATETIME_RE.test(value)) return false;
  const parsed = new Date(`${value}:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 16) === value;
}

function success(url: URL, priest: string, date: string, status: string): Response {
  const target = new URL('/spovedanie/gestionare', url);
  target.searchParams.set('preot', priest);
  target.searchParams.set('de_la', date);
  target.searchParams.set('stare', status);
  return Response.redirect(target, 303);
}

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonResponse({ error: 'Formular invalid.' }, 400);
  const action = value(form, 'actiune');
  const priest = value(form, 'preot');
  const date = value(form, 'de_la');
  if (!PRIEST_KEYS.has(priest) || !validDate(date)) {
    return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  }

  let result: { error: { code?: string } | null };
  if (action === 'interval' || action === 'blocaj') {
    const startsAt = value(form, 'incepe');
    const endsAt = value(form, 'se_incheie');
    if (!validLocalDateTime(startsAt) || !validLocalDateTime(endsAt) || startsAt >= endsAt) {
      return jsonResponse({ error: 'Intervalul introdus nu este valid.' }, 400);
    }
    if (action === 'interval') {
      const seats = Number(value(form, 'locuri'));
      if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
        return jsonResponse({ error: 'Numărul de locuri nu este valid.' }, 400);
      }
      result = await locals.supabase.rpc('create_confession_slot', {
        p_priest_key: priest,
        p_starts_at: startsAt.replace('T', ' '),
        p_ends_at: endsAt.replace('T', ' '),
        p_seat_count: seats,
      });
    } else {
      const label = value(form, 'descriere');
      if (label.length < 1 || label.length > 120) {
        return jsonResponse({ error: 'Descrierea blocajului nu este validă.' }, 400);
      }
      result = await locals.supabase.rpc('create_confession_block', {
        p_priest_key: priest,
        p_starts_at: startsAt.replace('T', ' '),
        p_ends_at: endsAt.replace('T', ' '),
        p_label: label,
      });
    }
  } else if (action === 'sterge') {
    const slot = value(form, 'interval');
    if (!isUuid(slot)) return jsonResponse({ error: 'Interval invalid.' }, 400);
    result = await locals.supabase.rpc('delete_confession_slot', { p_slot: slot });
  } else if (action === 'sterge-blocaj') {
    const block = value(form, 'interval');
    if (!isUuid(block)) return jsonResponse({ error: 'Blocaj invalid.' }, 400);
    result = await locals.supabase.rpc('delete_confession_block', { p_block: block });
  } else if (action === 'acorda' || action === 'retrage') {
    const profile = value(form, 'profil');
    if (!isUuid(profile)) return jsonResponse({ error: 'Utilizator invalid.' }, 400);
    result = await locals.supabase.rpc('set_confession_delegate', {
      p_priest_key: priest,
      p_profile: profile,
      p_granted: action === 'acorda',
    });
  } else {
    return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    if (result.error.code === '23P01' || result.error.code === '23505') {
      return jsonResponse({ error: 'Intervalul se suprapune sau conține programări.' }, 409);
    }
    return rpcErrorResponse(result.error);
  }
  return success(url, priest, date, action === 'acorda' || action === 'retrage' ? 'delegat' : 'salvat');
};