import { renderEmail } from '../email/templates';
import type { Validation } from '../users/validation';

export type SubscriptionPeriod = 'lunar' | 'trimestrial' | 'semestrial' | 'anual';
export type SubscriptionStatus = 'cerere' | 'activ' | 'incheiat';
export type SubscriptionDelivery = 'ridicare' | 'domiciliu';
export type PaymentMethod = 'numerar' | 'transfer' | 'altul';

export const PERIODS: readonly SubscriptionPeriod[] = ['lunar', 'trimestrial', 'semestrial', 'anual'];
export const PERIOD_LABELS: Record<SubscriptionPeriod, string> = {
  lunar: 'lunar',
  trimestrial: 'trimestrial',
  semestrial: 'semestrial',
  anual: 'anual',
};
/** Unitatea de plată: „… lei / lună”. */
export const PERIOD_UNITS: Record<SubscriptionPeriod, { one: string; many: string }> = {
  lunar: { one: 'lună', many: 'luni' },
  trimestrial: { one: 'trimestru', many: 'trimestre' },
  semestrial: { one: 'semestru', many: 'semestre' },
  anual: { one: 'an', many: 'ani' },
};
export const STATUS_LABELS: Record<SubscriptionStatus, string> = {
  cerere: 'Cerere în așteptare',
  activ: 'Activ',
  incheiat: 'Încheiat',
};
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['numerar', 'transfer', 'altul'];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  numerar: 'numerar',
  transfer: 'transfer bancar',
  altul: 'altă modalitate',
};
export const MAX_COPIES = 20;
export const MAX_PAYMENT_PERIODS = 24;
export const MAX_PRICE_CENTS = 10_000_000;
export const MAX_AMOUNT_CENTS = 100_000_000;

export interface SubscriptionBalance {
  paid_periods: number;
  due_periods: number;
  paid_until: string | null;
  next_due: string | null;
  owed_cents: number;
}

export interface ServiceRow {
  service_id: string;
  name: string;
  description: string;
  period: SubscriptionPeriod;
  price_cents: number;
  home_delivery: boolean;
}

export interface AdminServiceRow extends ServiceRow {
  is_active: boolean;
  active_count: number;
  request_count: number;
  overdue_count: number;
  has_subscriptions: boolean;
}

interface SubscriptionCommon extends SubscriptionBalance {
  subscription_id: string;
  service_id: string;
  status: SubscriptionStatus;
  copies: number;
  delivery: SubscriptionDelivery;
  delivery_address: string | null;
  starts_on: string | null;
  ends_on: string | null;
  requested_at: string;
}

export interface MySubscription extends SubscriptionCommon {
  service_name: string;
  period: SubscriptionPeriod;
  price_cents: number;
  home_delivery: boolean;
}

export interface AdminSubscription extends SubscriptionCommon {
  profile_id: string;
  account_id: number;
  display_name: string | null;
  has_email: boolean;
  requested_by_self: boolean;
  last_reminder_at: string | null;
}

export interface PaymentRow {
  payment_id: string;
  subscription_id: string;
  periods: number;
  amount_cents: number;
  method: PaymentMethod;
  paid_on: string;
  covers_from: string;
  covers_to: string;
  recorded_at?: string;
  cancelled_at?: string | null;
}

export function periodsLabel(period: SubscriptionPeriod, count: number): string {
  const unit = PERIOD_UNITS[period];
  return `${count} ${count === 1 ? unit.one : unit.many}`;
}

export function overduePeriods(balance: SubscriptionBalance): number {
  return Math.max(0, balance.due_periods - balance.paid_periods);
}

const money = new Intl.NumberFormat('ro-RO', { style: 'currency', currency: 'RON' });
export function formatMoney(cents: number): string {
  return money.format(Number(cents) / 100);
}

/** Suma în lei („12”, „12,5”, „12.50”) → bani. */
export function parseMoney(raw: unknown, max: number): Validation<number> {
  const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim().replace(/\s/g, '') : '';
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(value);
  const cents = match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN;
  return Number.isSafeInteger(cents) && cents <= max
    ? { ok: true, value: cents }
    : { ok: false, error: 'Suma trebuie să fie un număr de lei, cu cel mult două zecimale.' };
}

function parseIntInRange(raw: unknown, min: number, max: number, error: string): Validation<number> {
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,3}$/.test(raw.trim()) ? Number(raw) : NaN;
  return Number.isInteger(value) && value >= min && value <= max ? { ok: true, value } : { ok: false, error };
}

export function parseCopies(raw: unknown): Validation<number> {
  return parseIntInRange(raw, 1, MAX_COPIES, `Numărul de exemplare trebuie să fie între 1 și ${MAX_COPIES}.`);
}

export function parsePaymentPeriods(raw: unknown): Validation<number> {
  return parseIntInRange(raw, 1, MAX_PAYMENT_PERIODS, `O plată acoperă între 1 și ${MAX_PAYMENT_PERIODS} de perioade.`);
}

export function parsePeriod(raw: unknown): Validation<SubscriptionPeriod> {
  return PERIODS.includes(raw as SubscriptionPeriod)
    ? { ok: true, value: raw as SubscriptionPeriod }
    : { ok: false, error: 'Perioada de plată este invalidă.' };
}

export function parsePaymentMethod(raw: unknown): Validation<PaymentMethod> {
  return PAYMENT_METHODS.includes(raw as PaymentMethod)
    ? { ok: true, value: raw as PaymentMethod }
    : { ok: false, error: 'Modalitatea de plată este invalidă.' };
}

/** Livrarea și adresa (obligatorie doar la domiciliu). */
export function parseDelivery(
  rawDelivery: unknown,
  rawAddress: unknown,
): Validation<{ delivery: SubscriptionDelivery; address: string | null }> {
  if (rawDelivery !== 'ridicare' && rawDelivery !== 'domiciliu') return { ok: false, error: 'Modalitatea de livrare este invalidă.' };
  if (rawDelivery === 'ridicare') return { ok: true, value: { delivery: 'ridicare', address: null } };
  const address = typeof rawAddress === 'string' ? rawAddress.trim().replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n') : '';
  if (address.length < 5 || address.length > 300 || !/\p{L}/u.test(address)) {
    return { ok: false, error: 'Adresa de livrare trebuie să aibă între 5 și 300 de caractere.' };
  }
  return { ok: true, value: { delivery: 'domiciliu', address } };
}

/** Luna (`AAAA-LL`) → prima zi a lunii (`AAAA-LL-01`). Intervalul permis este verificat în baza de date. */
export function parseMonth(raw: unknown): Validation<string> {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  return match && Number(match[2]) >= 1 && Number(match[2]) <= 12
    ? { ok: true, value: `${value}-01` }
    : { ok: false, error: 'Luna trebuie să aibă forma AAAA-LL.' };
}

export function parseDate(raw: unknown): Validation<string> {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  return date && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
    ? { ok: true, value }
    : { ok: false, error: 'Data trebuie să aibă forma AAAA-LL-ZZ.' };
}

export interface ServiceInput {
  name: string;
  description: string;
  period: SubscriptionPeriod;
  priceCents: number;
  homeDelivery: boolean;
  isActive: boolean;
}

export function parseServiceInput(body: Record<string, unknown>): Validation<ServiceInput> {
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 120 || !/\p{L}/u.test(name)) {
    return { ok: false, error: 'Numele serviciului trebuie să aibă între 2 și 120 de caractere.' };
  }
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length > 1000) return { ok: false, error: 'Descrierea poate avea cel mult 1000 de caractere.' };
  const period = parsePeriod(body.period);
  if (!period.ok) return period;
  const price = parseMoney(body.price, MAX_PRICE_CENTS);
  if (!price.ok) return { ok: false, error: 'Prețul trebuie să fie un număr de lei, cu cel mult două zecimale.' };
  return {
    ok: true,
    value: {
      name,
      description,
      period: period.value,
      priceCents: price.value,
      homeDelivery: body.homeDelivery === true,
      isActive: body.isActive === true,
    },
  };
}

/** Data curentă la parohie (`AAAA-LL-ZZ`). */
export function parishToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const dayFormat = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeZone: 'UTC' });
const instantFormat = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeZone: 'Europe/Bucharest' });
const monthFormat = new Intl.DateTimeFormat('ro-RO', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Datele calendaristice (`AAAA-LL-ZZ`) fără conversie de fus orar; momentele (`timestamptz`) în ora parohiei. */
export function formatDay(value: string | null): string {
  if (!value) return '—';
  return value.length > 10 ? instantFormat.format(new Date(value)) : dayFormat.format(new Date(`${value}T00:00:00Z`));
}

export function formatMonth(value: string | null): string {
  return value ? monthFormat.format(new Date(`${value.slice(0, 10)}T00:00:00Z`)) : '—';
}

export function subscriptionsLink(origin: string): string {
  return `${origin}/abonamente`;
}

// E-mailurile nu conțin detalii despre abonament sau sume; acestea se văd doar în platformă.
export function subscriptionConfirmedEmail(link: string) {
  return renderEmail({
    subject: 'Abonament confirmat – Parohia Sfântul Silvestru',
    paragraphs: [
      'Abonamentul dumneavoastră a fost confirmat de parohie.',
      'Detaliile și situația plăților se găsesc în platformă, la secțiunea „Abonamente”.',
    ],
    action: { label: 'Vezi abonamentele', url: link },
  });
}

export function subscriptionReminderEmail(link: string) {
  return renderEmail({
    subject: 'Reamintire de plată – Parohia Sfântul Silvestru',
    paragraphs: [
      'Pentru unul dintre abonamentele dumneavoastră există perioade neachitate.',
      'Situația plăților se găsește în platformă, la secțiunea „Abonamente”. Plata se face la parohie.',
    ],
    action: { label: 'Vezi situația plăților', url: link },
    note: 'Dacă ați achitat deja, vă mulțumim și vă rugăm să ignorați mesajul.',
  });
}
