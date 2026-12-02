import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import {
  confessionLink,
  confessionNotificationEmail,
  parseAccountChoice,
  type ConfessionNotificationKind,
} from '../../../lib/confession/notifications';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const NOTIFICATION_BATCH = 20;

interface ClaimedNotification {
  notification_kind: ConfessionNotificationKind;
  was_cancelled: boolean;
  was_added: boolean;
  was_moved: boolean;
  recipient_email: string | null;
}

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

/** Parametrii de afișare (orele grilei, lunile) se păstrează după redirect. */
function viewParams(form: FormData): [string, string][] {
  const params: [string, string][] = [];
  for (const key of ['ora_de_la', 'ora_pana']) {
    const hour = value(form, key);
    if (/^\d{1,2}$/.test(hour) && Number(hour) <= 30) params.push([key, hour]);
  }
  const month = value(form, 'luna');
  if (MONTH_RE.test(month)) params.push(['luna', month]);
  return params;
}

function success(url: URL, priest: string, date: string, status: string, sessionId?: string, view: [string, string][] = []): Response {
  const target = new URL('/spovedanie/gestionare', url);
  target.searchParams.set('preot', priest);
  target.searchParams.set('de_la', date);
  for (const [key, param] of view) target.searchParams.set(key, param);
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
  view: [string, string][] = [],
): Response {
  if (request.headers.get('Accept')?.includes('text/html')) {
    return success(url, priest, date, status, undefined, view);
  }
  return jsonResponse({ error: message }, httpStatus);
}

/** Trimite un lot din coada notificărilor preotului; restul rămâne pentru apelurile următoare. */
async function sendNotificationBatch(locals: App.Locals, url: URL, priest: string): Promise<Response> {
  if (!locals.personalData || !(await locals.email.isConfigured())) {
    return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată; notificările rămân în așteptare.' }, 503);
  }
  const { data, error } = await locals.supabase.rpc('claim_confession_notifications', {
    p_priest_key: priest,
    p_limit: NOTIFICATION_BATCH,
  });
  if (error) return rpcErrorResponse(error);
  const link = confessionLink(url.origin);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of (data ?? []) as ClaimedNotification[]) {
    if (!row.recipient_email) {
      skipped += 1;
      continue;
    }
    try {
      await locals.email.send({
        to: await locals.personalData.open('email', row.recipient_email),
        ...confessionNotificationEmail(link, {
          kind: row.notification_kind,
          cancelled: row.was_cancelled,
          added: row.was_added,
          moved: row.was_moved,
        }),
        tags: ['programare'],
      });
      sent += 1;
    } catch (sendError) {
      failed += 1;
      console.error('Notificarea programării nu a putut fi trimisă', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
    }
  }
  const state = await locals.supabase.rpc('confession_edit_state', { p_priest_key: priest });
  const remaining = Number((state.data as { queued_notifications: number }[] | null)?.[0]?.queued_notifications ?? 0);
  return jsonResponse({ ok: true, sent, failed, skipped, remaining });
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
  const view = viewParams(form);

  if (action === 'trimite-notificari') return sendNotificationBatch(locals, url, priest);

  let result: { error: { code?: string } | null };
  if (action === 'editare-start') {
    result = await locals.supabase.rpc('start_confession_edit', { p_priest_key: priest });
  } else if (action === 'editare-confirma') {
    const confirmed = await locals.supabase.rpc('confirm_confession_edit', { p_priest_key: priest });
    result = confirmed;
    const published = Number((confirmed.data as { published_sessions: number }[] | null)?.[0]?.published_sessions ?? 0);
    if (!confirmed.error && published > 0 && value(form, 'notifica_locuri') === '1') {
      const announced = await locals.supabase.rpc('start_confession_places_announcement', { p_priest_key: priest });
      if (announced.error && announced.error.code !== '22023') {
        console.error('Notificarea locurilor noi nu a putut fi pregătită', { code: announced.error.code });
      }
    }
  } else if (action === 'anunta-locuri') {
    result = await locals.supabase.rpc('start_confession_places_announcement', { p_priest_key: priest });
    if (result.error?.code === '22023') {
      return feedbackResponse(request, url, priest, date, 'fara-locuri-noi', 'Nu există locuri noi de anunțat.', 409, view);
    }
  } else if (action === 'anulare-programare') {
    const booking = value(form, 'programare');
    if (!isUuid(booking)) return feedbackResponse(request, url, priest, date, 'invalid', 'Programare invalidă.', 400, view);
    result = await locals.supabase.rpc('manager_cancel_confession_booking', { p_booking: booking });
  } else if (action === 'programeaza') {
    const slot = value(form, 'interval');
    const seat = Number(value(form, 'loc'));
    const account = parseAccountChoice(value(form, 'enorias'));
    if (!isUuid(slot) || !Number.isInteger(seat) || seat < 1 || seat > 50 || account === null) {
      return feedbackResponse(request, url, priest, date, 'enorias-invalid', 'Alegeți enoriașul din listă sau introduceți ID-ul contului.', 400, view);
    }
    result = await locals.supabase.rpc('assign_confession_seat', { p_slot: slot, p_seat: seat, p_account: account });
    if (result.error?.code === '23514') {
      return feedbackResponse(request, url, priest, date, 'alt-duhovnic', 'Enoriașul are ales alt duhovnic.', 409, view);
    }
    if (result.error?.code === '23505') {
      return feedbackResponse(request, url, priest, date, 'deja-programat', 'Enoriașul are deja un loc în această sesiune.', 409, view);
    }
    if (result.error?.code === '22023') {
      return feedbackResponse(request, url, priest, date, 'enorias-invalid', 'Enoriașul nu există sau locul nu mai poate fi modificat.', 400, view);
    }
  } else if (action === 'eligibilitate') {
    const enabled = value(form, 'interval_activ') === '1';
    const minimumDays = Number(value(form, 'zile_minime'));
    if (!Number.isInteger(minimumDays) || minimumDays < 1 || minimumDays > 365) {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Intervalul minim trebuie să fie între 1 și 365 de zile.', 400, view);
    }
    result = await locals.supabase.rpc('update_confession_priest_eligibility', {
      p_priest_key: priest,
      p_enabled: enabled,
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
    if (result.error.code === '55000') {
      return feedbackResponse(request, url, priest, date, 'editare-inchisa', 'Porniți editarea programului.', 409, view);
    }
    if (result.error.code === '23P01') {
      return feedbackResponse(request, url, priest, date, 'ocupat', 'Intervalul se suprapune cu un interval existent.', 409, view);
    }
    if (result.error.code === '23505') {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Numărul de locuri nu poate coborî sub locurile deja rezervate.', 409, view);
    }
    if (result.error.code === '42501') {
      return feedbackResponse(request, url, priest, date, 'interzis', 'Nu aveți permisiunea pentru această acțiune.', 403, view);
    }
    if (result.error.code === '22023') {
      return feedbackResponse(request, url, priest, date, 'invalid', 'Datele introduse nu sunt valide.', 400, view);
    }
    return feedbackResponse(request, url, priest, date, 'eroare', 'Operația nu a putut fi efectuată.', 500, view);
  }
  const returnDate = action === 'repetare' ? value(form, 'incepand') : date;
  const editedSession = action === 'setari-sesiune' ? value(form, 'interval') : undefined;
  const statuses: Record<string, string> = {
    eligibilitate: 'eligibilitate-salvata',
    acorda: 'delegat',
    retrage: 'delegat',
    'editare-start': 'editare',
    'editare-confirma': 'confirmat',
    'anunta-locuri': 'anuntat',
  };
  return success(url, priest, returnDate, statuses[action] ?? 'salvat', editedSession, view);
};