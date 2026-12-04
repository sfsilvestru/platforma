/** Calculele calendarului de gestionare a spovedaniei (grilă săptămânală și calendar lunar), fără acces la date. */

export interface CalendarRow {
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
  published: boolean | null;
}

export interface SeatInfo {
  seat: number;
  startsAt: string;
  endsAt: string;
  bookingId: string | null;
  name: string | null;
}

export interface SlotEvent {
  type: 'slot';
  id: string;
  starts_at: string;
  ends_at: string;
  seat_count: number;
  minutes_per_seat: number;
  published: boolean;
  seats: SeatInfo[];
  bookedCount: number;
}

export interface BlockEvent {
  type: 'block';
  id: string;
  starts_at: string;
  ends_at: string;
  label: string | null;
}

export type CalendarEvent = SlotEvent | BlockEvent;

export interface PlacedEvent {
  event: CalendarEvent;
  /** Ziua în care este afișat evenimentul (pentru cele de după miezul nopții: ziua precedentă). */
  day: string;
  /** Minute de la miezul nopții zilei afișate; pot depăși 1440. */
  start: number;
  end: number;
}

export type GridCell =
  | { kind: 'event'; event: CalendarEvent; rowSpan: number }
  | { kind: 'covered' }
  | { kind: 'empty'; minute: number };

export const GRID_STEP_MINUTE = 5;
export const DEFAULT_GRID_START_HOUR = 7;
export const DEFAULT_GRID_END_HOUR = 23;
/** Grila se poate extinde până la 06:00 în ziua următoare. */
export const MAX_GRID_END_HOUR = 30;
/** Sesiunile care încep înainte de această oră sunt afișate ca prelungire a zilei precedente. */
const NIGHT_LIMIT_MINUTE = 6 * 60;

export function plusDays(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function validDate(value: string | null): value is string {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

export function weekdayStart(value: string): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

export function localDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Sesiunile încheiate (istoricul) nu se mai editează; programatorul le arată separat, estompate. */
export function withoutEndedSessions<T extends Pick<CalendarRow, 'item_type' | 'ends_at'>>(rows: readonly T[], now = new Date()): T[] {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const v = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const stamp = `${v.year}-${v.month}-${v.day} ${v.hour}:${v.minute}:${v.second}`;
  return rows.filter((row) => row.item_type !== 'slot' || row.ends_at.slice(0, 19).replace('T', ' ') > stamp);
}

export function dayName(value: string): string {
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  const formatted = new Intl.DateTimeFormat('ro-RO', {
    timeZone: 'Europe/Bucharest', weekday: 'long', day: 'numeric', month: 'long',
  }).format(date);
  return formatted.charAt(0).toLocaleUpperCase('ro-RO') + formatted.slice(1);
}

export function addMinutes(value: string, minutes: number): string {
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  date.setUTCMinutes(date.getUTCMinutes() + minutes);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function minutesSince(day: string, timestamp: string): number {
  return Math.round((Date.parse(`${timestamp.replace(' ', 'T')}Z`) - Date.parse(`${day}T00:00:00Z`)) / 60_000);
}

/** Ora din grilă; orele de după miezul nopții primesc sufixul „+1”. */
export function formatGridMinute(minute: number): string {
  const hour = Math.floor(minute / 60);
  const label = `${String(hour % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
  return hour >= 24 ? `${label} (+1)` : label;
}

export function parseGridHour(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null || !/^\d{1,2}$/.test(raw)) return fallback;
  const hour = Number(raw);
  return hour >= min && hour <= max ? hour : fallback;
}

/** Grupează rândurile (un rând per loc) în sesiuni cu locurile lor și blocaje. */
export function buildEvents(rows: readonly CalendarRow[]): CalendarEvent[] {
  const slots = new Map<string, SlotEvent>();
  const blocks: BlockEvent[] = [];
  for (const row of rows) {
    if (row.item_type === 'block') {
      blocks.push({ type: 'block', id: row.item_id, starts_at: row.starts_at, ends_at: row.ends_at, label: row.label });
      continue;
    }
    const minutes = row.minutes_per_seat ?? 15;
    const slot = slots.get(row.item_id) ?? {
      type: 'slot' as const,
      id: row.item_id,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      seat_count: row.seat_count ?? 0,
      minutes_per_seat: minutes,
      published: row.published !== false,
      seats: [],
      bookedCount: 0,
    };
    const seat = row.seat_number ?? slot.seats.length + 1;
    const startsAt = addMinutes(row.starts_at, (seat - 1) * minutes);
    const booked = Boolean(row.occupied && row.booking_id);
    slot.seats.push({
      seat,
      startsAt,
      endsAt: addMinutes(startsAt, minutes),
      bookingId: booked ? row.booking_id : null,
      name: booked ? row.booked_by : null,
    });
    if (booked) slot.bookedCount += 1;
    slots.set(row.item_id, slot);
  }
  for (const slot of slots.values()) slot.seats.sort((a, b) => a.seat - b.seat);
  return [...slots.values(), ...blocks].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

/**
 * Așază evenimentele pe zilele săptămânii și extinde grila (implicit 07:00–23:00) cât să le cuprindă.
 * Ce începe după miezul nopții (înainte de 06:00) se afișează în continuarea zilei precedente.
 */
export function placeEvents(events: readonly CalendarEvent[], weekDates: readonly string[], startHour: number, endHour: number) {
  const placed: PlacedEvent[] = [];
  for (const event of events) {
    let day = event.starts_at.slice(0, 10);
    let start = minutesSince(day, event.starts_at);
    if (start < Math.min(startHour * 60, NIGHT_LIMIT_MINUTE)) {
      day = plusDays(day, -1);
      start += 24 * 60;
    }
    if (!weekDates.includes(day)) continue;
    placed.push({ event, day, start, end: minutesSince(day, event.ends_at) });
  }
  const gridStart = Math.min(startHour * 60, ...placed.map((item) => Math.floor(item.start / 60) * 60));
  const gridEnd = Math.min(
    MAX_GRID_END_HOUR * 60,
    Math.max(endHour * 60, ...placed.map((item) => Math.ceil(item.end / 60) * 60)),
  );
  return { placed, gridStart, gridEnd };
}

export function buildDayGrid(placed: readonly PlacedEvent[], day: string, gridStart: number, gridEnd: number): GridCell[] {
  const rowCount = (gridEnd - gridStart) / GRID_STEP_MINUTE;
  const positioned = placed
    .filter((item) => item.day === day)
    .map((item) => ({
      event: item.event,
      rowStart: Math.max(0, Math.floor((item.start - gridStart) / GRID_STEP_MINUTE)),
      rowEnd: Math.min(rowCount, Math.ceil((item.end - gridStart) / GRID_STEP_MINUTE)),
    }))
    .filter((item) => item.rowEnd > item.rowStart);
  return Array.from({ length: rowCount }, (_, index): GridCell => {
    const starts = positioned.find((item) => item.rowStart === index);
    if (starts) return { kind: 'event', event: starts.event, rowSpan: starts.rowEnd - starts.rowStart };
    const covered = positioned.some((item) => item.rowStart < index && item.rowEnd > index);
    return covered ? { kind: 'covered' } : { kind: 'empty', minute: gridStart + index * GRID_STEP_MINUTE };
  });
}

export interface MonthDay {
  date: string;
  number: number;
  inMonth: boolean;
  sessions: number;
  unpublished: number;
}

export interface MonthView {
  key: string;
  title: string;
  weeks: { start: string; days: MonthDay[] }[];
}

export function shiftMonth(month: string, delta: number): string {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function monthView(month: string, sessionDays: ReadonlyMap<string, { sessions: number; unpublished: number }>): MonthView {
  const first = `${month}-01`;
  const last = plusDays(`${shiftMonth(month, 1)}-01`, -1);
  const weeks: MonthView['weeks'] = [];
  for (let start = weekdayStart(first); start <= last; start = plusDays(start, 7)) {
    weeks.push({
      start,
      days: Array.from({ length: 7 }, (_, index) => {
        const date = plusDays(start, index);
        const info = sessionDays.get(date);
        return {
          date,
          number: Number(date.slice(-2)),
          inMonth: date.slice(0, 7) === month,
          sessions: info?.sessions ?? 0,
          unpublished: info?.unpublished ?? 0,
        };
      }),
    });
  }
  const title = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', month: 'long', year: 'numeric' })
    .format(new Date(`${first}T12:00:00Z`));
  return { key: month, title, weeks };
}
