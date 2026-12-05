import type { Validation } from '../users/validation';

export const TITLE_MAX = 120;
export const COORDINATOR_MAX = 120;
export const DESCRIPTION_MAX = 2000;
export const LOCATION_MAX = 120;
export const TOPIC_MAX = 200;
export const AGE_MIN = 0;
export const AGE_MAX = 18;

export interface ProgramRow {
  program_id: string;
  title: string;
  coordinator: string | null;
  age_min: number;
  age_max: number;
  description: string;
  enrollment_open: boolean;
  enrolled_count: number | string;
}

export interface AdminProgramRow extends ProgramRow {
  draft_count: number | string;
  upcoming_count: number | string;
}

export interface EnrollablePerson {
  profile_id: string;
  display_name: string | null;
  group_id: string | null;
  group_kind: 'familie' | 'social' | null;
  group_name: string | null;
  enrolled_programs: string[];
}

export interface MyEnrollment {
  enrollment_id: string;
  program_id: string;
  title: string;
  coordinator: string | null;
  profile_id: string;
  display_name: string | null;
  is_self: boolean;
  can_cancel: boolean;
  next_starts_at: string | null;
  next_ends_at: string | null;
  next_location: string | null;
  next_topic: string | null;
}

export interface NotificationMember {
  member_id: string;
  display_name: string | null;
  muted: boolean;
  opted_out: boolean;
  all_members: boolean;
}

export interface AdminEnrollment {
  enrollment_id: string;
  profile_id: string;
  display_name: string | null;
  account_id: number;
  group_kind: 'familie' | 'social' | null;
  group_name: string | null;
  has_access: boolean;
  enrolled_at: string;
}

export interface AdminMeeting {
  meeting_id: string;
  starts_at: string;
  ends_at: string;
  location: string;
  topic: string;
  published_at: string | null;
}

export interface ProgramInput {
  title: string;
  coordinator: string;
  ageMin: number;
  ageMax: number;
  description: string;
  enrollmentOpen: boolean;
}

export interface MeetingInput {
  startsAt: string;
  endsAt: string;
  location: string;
  topic: string;
}

const oneLine = (raw: unknown) => (typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '');

function parseAge(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,2}$/.test(raw.trim()) ? Number(raw) : NaN;
  return Number.isInteger(value) && value >= AGE_MIN && value <= AGE_MAX ? value : null;
}

export function parseProgramInput(body: Record<string, unknown>): Validation<ProgramInput> {
  const title = oneLine(body.title);
  if (title.length < 2 || title.length > TITLE_MAX || !/\p{L}/u.test(title)) {
    return { ok: false, error: `Titlul trebuie să aibă între 2 și ${TITLE_MAX} de caractere.` };
  }
  const coordinator = oneLine(body.coordinator);
  if (coordinator.length < 2 || coordinator.length > COORDINATOR_MAX || !/\p{L}/u.test(coordinator)) {
    return { ok: false, error: `Coordonatorul trebuie să aibă între 2 și ${COORDINATOR_MAX} de caractere.` };
  }
  const ageMin = parseAge(body.ageMin);
  const ageMax = parseAge(body.ageMax);
  if (ageMin === null || ageMax === null || ageMin > ageMax) {
    return { ok: false, error: `Intervalul de vârstă trebuie să fie între ${AGE_MIN} și ${AGE_MAX} ani, cu vârsta minimă cel mult egală cu cea maximă.` };
  }
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length > DESCRIPTION_MAX) return { ok: false, error: `Descrierea poate avea cel mult ${DESCRIPTION_MAX} de caractere.` };
  return { ok: true, value: { title, coordinator, ageMin, ageMax, description, enrollmentOpen: body.enrollmentOpen === true } };
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Data și orele (ora parohiei), în aceeași zi; locul și tema sunt opționale. */
export function parseMeetingInput(body: Record<string, unknown>): Validation<MeetingInput> {
  const date = typeof body.date === 'string' ? body.date.trim() : '';
  const start = typeof body.start === 'string' ? body.start.trim() : '';
  const end = typeof body.end === 'string' ? body.end.trim() : '';
  if (!validDate(date)) return { ok: false, error: 'Data trebuie să aibă forma AAAA-LL-ZZ.' };
  if (!TIME_RE.test(start) || !TIME_RE.test(end)) return { ok: false, error: 'Orele trebuie să aibă forma HH:MM.' };
  if (end <= start) return { ok: false, error: 'Ora de sfârșit trebuie să fie după ora de început.' };
  const location = oneLine(body.location);
  if (location.length > LOCATION_MAX) return { ok: false, error: `Locul poate avea cel mult ${LOCATION_MAX} de caractere.` };
  const topic = oneLine(body.topic);
  if (topic.length > TOPIC_MAX) return { ok: false, error: `Tema poate avea cel mult ${TOPIC_MAX} de caractere.` };
  return { ok: true, value: { startsAt: `${date}T${start}:00`, endsAt: `${date}T${end}:00`, location, topic } };
}

export function ageLabel(min: number, max: number): string {
  return min === max ? `${min} ani` : `${min}–${max} ani`;
}

/** Ziua unei date locale (`AAAA-LL-ZZTHH:MM`), ex. „Sâmbătă, 5 decembrie”. */
export function meetingDay(value: string): string {
  const formatted = new Intl.DateTimeFormat('ro-RO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(`${value.slice(0, 10)}T12:00:00Z`));
  return formatted.charAt(0).toLocaleUpperCase('ro-RO') + formatted.slice(1);
}

export function meetingTime(startsAt: string, endsAt: string): string {
  return `${startsAt.slice(11, 16)}–${endsAt.slice(11, 16)}`;
}
