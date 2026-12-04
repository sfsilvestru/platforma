import type { APIRoute } from 'astro';
import { jsonResponse } from '../../../lib/http';
import { revealRows } from '../../../lib/personal-data/cipher';

const PRIEST_KEYS = new Set(['alexandru_gherasim', 'adrian_argintariu', 'cristian_galeriu']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface CalendarRow {
  item_type: 'slot' | 'block';
  item_id: string;
  starts_at: string;
  ends_at: string;
  label: string | null;
  seat_count: number | null;
  minutes_per_seat: number | null;
  seat_number: number | null;
  occupied: boolean | null;
  booking_id: string | null;
  booked_by: string | null;
  holder_profile_id: string | null;
  past?: boolean | null;
  attendance?: string | null;
}

function validDate(value: string | null): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export const GET: APIRoute = async ({ url, locals }) => {
  const priest = url.searchParams.get('preot');
  const from = url.searchParams.get('de_la');
  const until = url.searchParams.get('pana');
  const expectedUntil = validDate(from) ? new Date(`${from}T12:00:00Z`) : null;
  expectedUntil?.setUTCDate(expectedUntil.getUTCDate() + 6);
  const expectedUntilValue = expectedUntil?.toISOString().slice(0, 10);
  if (!priest || !PRIEST_KEYS.has(priest) || !validDate(from) || !validDate(until) || until !== expectedUntilValue) {
    return jsonResponse({ error: 'Calendar invalid.' }, 400);
  }

  const [calendarResult, presenceResult, optionsResult, restrictionResult] = await Promise.all([
    locals.supabase.rpc('confession_calendar', { p_priest_key: priest, p_from: from, p_until: until }),
    locals.supabase.rpc('active_confession_visitors', { p_priest_key: priest }),
    locals.supabase.rpc('confession_priest_options'),
    locals.supabase.rpc('confession_restricted_booking_days', { p_from: from, p_until: until }),
  ]);
  if (calendarResult.error || presenceResult.error || optionsResult.error || restrictionResult.error) {
    return jsonResponse({ error: 'Disponibilitatea nu a putut fi actualizată.' }, 503);
  }

  const options = (optionsResult.data ?? []) as { priest_key: string; can_manage: boolean }[];
  const canManage = Boolean(options.find((option) => option.priest_key === priest)?.can_manage);
  const restrictedDays = ((restrictionResult.data ?? []) as { blocked_day: string }[])
    .map((row) => row.blocked_day);
  const slots: {
    id: string;
    sessionId: string;
    seatNumber: number;
    startsAt: string;
    endsAt: string;
    occupied: boolean;
    myBookingId: string | null;
    holder?: string | null;
    bookedBy?: string | null;
    past?: boolean;
    attendance?: string | null;
  }[] = [];
  const blocks: { id: string; startsAt: string; endsAt: string; label: string | null }[] = [];
  // Baza de date dă programarea și numele doar titularului, reprezentantului lui sau gestionarului.
  const rows = await revealRows(locals.personalData, (calendarResult.data ?? []) as CalendarRow[], 'booked_by', 'display_name');
  const me = locals.profile?.id;

  for (const row of rows) {
    if (row.item_type === 'block') {
      blocks.push({ id: row.item_id, startsAt: row.starts_at, endsAt: row.ends_at, label: row.label });
      continue;
    }
    const seatNumber = row.seat_number ?? 1;
    const minutes = row.minutes_per_seat ?? 15;
    const startsAt = addMinutes(row.starts_at, (seatNumber - 1) * minutes);
    slots.push({
      id: `${row.item_id}:${seatNumber}`,
      sessionId: row.item_id,
      seatNumber,
      startsAt,
      endsAt: addMinutes(startsAt, minutes),
      occupied: Boolean(row.occupied),
      myBookingId: row.booking_id,
      ...(row.booking_id
        ? { holder: row.holder_profile_id === me ? 'personal' : row.holder_profile_id, bookedBy: row.booked_by }
        : {}),
      ...(row.past ? { past: true } : {}),
      ...(row.attendance ? { attendance: row.attendance } : {}),
    });
  }

  return jsonResponse({
    slots,
    blocks,
    activeParishioners: Number(presenceResult.data) || 0,
    restrictedDays: canManage ? [] : restrictedDays,
  });
};

function addMinutes(value: string, minutes: number): string {
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  date.setUTCMinutes(date.getUTCMinutes() + minutes);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export const POST: APIRoute = async ({ request, url, locals }) => {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== url.origin) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { priest } = body as { priest?: unknown };
  if (typeof priest !== 'string' || !PRIEST_KEYS.has(priest)) return jsonResponse({ error: 'Preot invalid.' }, 400);

  const { data, error } = await locals.supabase.rpc('heartbeat_confession_presence', { p_priest_key: priest });
  if (error) return jsonResponse({ error: 'Prezența nu a putut fi actualizată.' }, 503);
  return jsonResponse({ activeParishioners: Number(data) || 0 });
};