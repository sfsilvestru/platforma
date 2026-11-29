export type LoginIdentifier =
  | { kind: 'account_id'; accountId: string }
  | { kind: 'email'; email: string }
  | { kind: 'phone'; phone: string }
  | { kind: 'name'; name: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_CHARS_RE = /^[+\d\s().-]+$/;
// ID-urile de cont încep de la 100001; telefoanele au cel puțin 9 cifre.
const ACCOUNT_ID_RE = /^[1-9]\d{5,7}$/;

/** Normalizează un număr de telefon (implicit România) în format E.164, ex. 0722123456 -> +40722123456. */
export function normalizePhone(raw: string): string | null {
  if (!PHONE_CHARS_RE.test(raw)) return null;
  let digits = raw.replace(/[\s().-]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (/^0\d{9}$/.test(digits)) digits = `+40${digits.slice(1)}`;
  if (/^40\d{9}$/.test(digits)) digits = `+${digits}`;
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Identificatorul de autentificare poate fi ID-ul contului, e-mail, telefon sau numele vizual. */
export function parseLoginIdentifier(raw: string): LoginIdentifier | null {
  const value = raw.trim();
  if (value.length < 2 || value.length > 254) return null;

  if (ACCOUNT_ID_RE.test(value)) return { kind: 'account_id', accountId: value };

  if (value.includes('@')) {
    return EMAIL_RE.test(value) ? { kind: 'email', email: value.toLowerCase() } : null;
  }

  if (/\d/.test(value) && PHONE_CHARS_RE.test(value)) {
    const phone = normalizePhone(value);
    return phone ? { kind: 'phone', phone } : null;
  }

  return value.length <= 80 ? { kind: 'name', name: value } : null;
}
