import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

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

function validTime(value: string): boolean {
  if (!TIME_RE.test(value)) return false;
  const [hours, minutes] = value.split(':').map(Number);
  return hours < 24 && minutes < 60;
}

function success(url: URL, priest: string, date: string, status: string, sessionId?: string): Response {
  const target = new URL('/spovedanie/gestionare', url);
  target.searchParams.set('preot', priest);
  target.searchParams.set('de_la', date);
  target.searchParams.set('stare', status);
  if (sessionId) target.searchParams.set('sesiune', sessionId);
  return new Response(null, { status: 303, headers: { Location: target.toString() } });
}

function feedbackResponse(
  request: Request,
  url: URL,
  priest: string,
  date: string,
  status: string,
  message: string,
  httpStatus: number,
): Response {
  if (request.headers.get('Accept')?.includes('text/html')) {
    return success(url, priest, date, status);
  }
  return jsonResponse({ error: message }, httpStatus);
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
  if (action === 'regula-programare') {
    const minimumDays = Number(value(form, 'zile_minime'));
    if (!Number.isInteger(minimumDays) || minimumDays < 1 || minimumDays > 365) {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Intervalul minim trebuie să fie între 1 și 365 de zile.', 400);
    }
    result = await locals.supabase.rpc('update_confession_priest_booking_policy', {
      p_priest_key: priest,
      p_minimum_days: minimumDays,
    });
  } else if (action === 'repetare') {
    const from = value(form, 'incepand');
    const until = value(form, 'pana');
    const startTime = value(form, 'ora_inceput');
    const endTime = value(form, 'ora_final');
    const weekdays = form.getAll('zile').map((day) => Number(day));
    const seats = Number(value(form, 'locuri'));
    if (!validDate(from) || !validDate(until) || from > until
      || !validTime(startTime) || !validTime(endTime) || startTime >= endTime
      || weekdays.length < 1 || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)
      || new Set(weekdays).size !== weekdays.length
      || !Number.isInteger(seats) || seats < 1 || seats > 50) {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Verificați perioada, zilele, orele și numărul de locuri.', 400);
    }
    result = await locals.supabase.rpc('create_confession_schedule', {
      p_priest_key: priest,
      p_from: from,
      p_until: until,
      p_weekdays: weekdays,
      p_start_time: startTime,
      p_end_time: endTime,
      p_seat_count: seats,
    });
  } else if (action === 'interval' || action === 'blocaj') {
    const startsAt = value(form, 'incepe');
    const endsAt = value(form, 'se_incheie');
    if (!validLocalDateTime(startsAt) || !validLocalDateTime(endsAt) || startsAt >= endsAt) {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Intervalul introdus nu este valid.', 400);
    }
    if (action === 'interval') {
      const seats = Number(value(form, 'locuri'));
      if (!Number.isInteger(seats) || seats < 1 || seats > 50) {
        return feedbackResponse(request, url, priest, date, 'invalid', 'Numărul de locuri nu este valid.', 400);
      }
      const minutesPerSeat = Number(value(form, 'minute_loc') || '15');
      if (!Number.isInteger(minutesPerSeat) || minutesPerSeat < 5 || minutesPerSeat > 720 || minutesPerSeat % 5 !== 0) {
        return feedbackResponse(request, url, priest, date, 'invalid', 'Minutele alocate fiecărui loc trebuie să fie multiplu de 5.', 400);
      }
      const durationMinutes = (Date.parse(`${endsAt}:00Z`) - Date.parse(`${startsAt}:00Z`)) / 60_000;
      if (seats * minutesPerSeat > durationMinutes) {
        return feedbackResponse(request, url, priest, date, 'invalid', 'Locurile și minutele alocate depășesc durata sesiunii.', 400);
      }
      result = await locals.supabase.rpc('create_confession_slot', {
        p_priest_key: priest,
        p_starts_at: startsAt.replace('T', ' '),
        p_ends_at: endsAt.replace('T', ' '),
        p_seat_count: seats,
        p_minutes_per_seat: minutesPerSeat,
      });
    } else {
      const label = value(form, 'descriere');
      if (label.length < 1 || label.length > 120) {
        return feedbackResponse(request, url, priest, date, 'invalid', 'Descrierea blocajului nu este validă.', 400);
      }
      result = await locals.supabase.rpc('create_confession_block', {
        p_priest_key: priest,
        p_starts_at: startsAt.replace('T', ' '),
        p_ends_at: endsAt.replace('T', ' '),
        p_label: label,
      });
    }
  } else if (action === 'setari-sesiune') {
    const slot = value(form, 'interval');
    const seats = Number(value(form, 'locuri'));
    const minutesPerSeat = Number(value(form, 'minute_loc'));
    if (!isUuid(slot) || !Number.isInteger(seats) || seats < 1 || seats > 50
      || !Number.isInteger(minutesPerSeat) || minutesPerSeat < 5 || minutesPerSeat > 720 || minutesPerSeat % 5 !== 0) {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Setările sesiunii nu sunt valide.', 400);
    }
    result = await locals.supabase.rpc('update_confession_slot_settings', {
      p_slot: slot,
      p_seat_count: seats,
      p_minutes_per_seat: minutesPerSeat,
    });
  } else if (action === 'sterge') {
    const slot = value(form, 'interval');
    if (!isUuid(slot)) return feedbackResponse(request, url, priest, date, 'invalid', 'Interval invalid.', 400);
    result = await locals.supabase.rpc('delete_confession_slot', { p_slot: slot });
  } else if (action === 'sterge-blocaj') {
    const block = value(form, 'interval');
    if (!isUuid(block)) return feedbackResponse(request, url, priest, date, 'invalid', 'Blocaj invalid.', 400);
    result = await locals.supabase.rpc('delete_confession_block', { p_block: block });
  } else if (action === 'acorda' || action === 'retrage') {
    const profile = value(form, 'profil');
    if (!isUuid(profile)) return feedbackResponse(request, url, priest, date, 'invalid', 'Utilizator invalid.', 400);
    result = await locals.supabase.rpc('set_confession_delegate', {
      p_priest_key: priest,
      p_profile: profile,
      p_granted: action === 'acorda',
    });
  } else {
    return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    if (result.error.code === '23P01') {
      return feedbackResponse(request, url, priest, date, 'ocupat', 'Intervalul se suprapune cu un interval existent.', 409);
    }
    if (result.error.code === '23505') {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Numărul de locuri nu poate coborî sub locurile deja rezervate.', 409);
    }
    if (result.error.code === '42501') {
      return feedbackResponse(request, url, priest, date, 'interzis', 'Nu aveți permisiunea pentru această acțiune.', 403);
    }
    if (result.error.code === '22023') {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Datele introduse nu sunt valide.', 400);
    }
    return feedbackResponse(request, url, priest, date, 'eroare', 'Operația nu a putut fi efectuată.', 500);
  }
  const returnDate = action === 'repetare' ? value(form, 'incepand') : date;
  const editedSession = action === 'setari-sesiune' ? value(form, 'interval') : undefined;
  const status = action === 'regula-programare'
    ? 'regula-salvata'
    : action === 'acorda' || action === 'retrage' ? 'delegat' : 'salvat';
  return success(url, priest, returnDate, status, editedSession);
};