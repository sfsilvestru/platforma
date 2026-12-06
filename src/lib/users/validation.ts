import { normalizePhone } from '../auth/identifier';
import type { UserRole } from '../permissions/profile';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES: readonly UserRole[] = ['enorias', 'preot'];
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/** Politica parolei pentru conturi noi: lungime și toate cele patru categorii de caractere. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `Parola trebuie să aibă cel puțin ${MIN_PASSWORD_LENGTH} caractere.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return 'Parola este prea lungă.';
  if (!/\p{Ll}/u.test(password)) return 'Parola trebuie să conțină cel puțin o literă mică.';
  if (!/\p{Lu}/u.test(password)) return 'Parola trebuie să conțină cel puțin o literă mare.';
  if (!/\p{N}/u.test(password)) return 'Parola trebuie să conțină cel puțin o cifră.';
  if (!/[^\p{L}\p{N}\s]/u.test(password)) return 'Parola trebuie să conțină cel puțin un simbol.';
  return null;
}

/** Numele vizual este și identificator de login, deci trebuie să conțină o literă (nu poate arăta ca un ID sau telefon). */
export function parseDisplayName(raw: unknown): Validation<string> {
  const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (value.length < 2 || value.length > 80) return { ok: false, error: 'Numele vizual trebuie să aibă între 2 și 80 de caractere.' };
  if (!/\p{L}/u.test(value) || value.includes('@')) {
    return { ok: false, error: 'Numele vizual trebuie să conțină litere și nu poate fi un e-mail.' };
  }
  return { ok: true, value };
}

export function parseOptionalEmail(raw: unknown): Validation<string | null> {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!value) return { ok: true, value: null };
  if (value.length > 254 || !EMAIL_RE.test(value)) return { ok: false, error: 'Adresa de e-mail nu este validă.' };
  return { ok: true, value };
}

export function parseRequiredEmail(raw: unknown): Validation<string> {
  const result = parseOptionalEmail(raw);
  if (!result.ok) return result;
  return result.value ? { ok: true, value: result.value } : { ok: false, error: 'Adresa de e-mail este obligatorie.' };
}

/** Numele de familie sau prenumele: 1–80 de caractere, cu cel puțin o literă; gol înseamnă necompletat. */
export function parsePersonName(raw: unknown, label: 'Numele de familie' | 'Prenumele'): Validation<string | null> {
  const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!value) return { ok: true, value: null };
  if (value.length > 80 || !/\p{L}/u.test(value) || value.includes('@')) {
    return { ok: false, error: `${label} trebuie să aibă cel mult 80 de caractere și să conțină litere.` };
  }
  return { ok: true, value };
}

export function parseRequiredPersonName(raw: unknown, label: 'Numele de familie' | 'Prenumele'): Validation<string> {
  const result = parsePersonName(raw, label);
  if (!result.ok) return result;
  return result.value ? { ok: true, value: result.value } : { ok: false, error: `${label} este obligatoriu.` };
}

export function parseOptionalPhone(raw: unknown): Validation<string | null> {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { ok: true, value: null };
  const phone = normalizePhone(value);
  return phone ? { ok: true, value: phone } : { ok: false, error: 'Numărul de telefon nu este valid.' };
}

export function parseRole(raw: unknown): Validation<UserRole> {
  return ROLES.includes(raw as UserRole) ? { ok: true, value: raw as UserRole } : { ok: false, error: 'Rol invalid.' };
}

export function parseGroupName(raw: unknown): Validation<string> {
  const value = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (value.length < 2 || value.length > 80 || !/\p{L}/u.test(value)) {
    return { ok: false, error: 'Numele grupului trebuie să aibă între 2 și 80 de caractere și să conțină litere.' };
  }
  return { ok: true, value };
}

export function parseAccountId(raw: unknown): Validation<number> {
  const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  return /^[1-9]\d{5,7}$/.test(value) ? { ok: true, value: Number(value) } : { ok: false, error: 'ID-ul contului nu este valid.' };
}

export type GroupMemberIdentifier =
  | { kind: 'id'; value: number }
  | { kind: 'lookup'; field: 'display_name' | 'email' | 'phone'; value: string };

export function parseGroupMemberIdentifier(raw: unknown): Validation<GroupMemberIdentifier> {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (/^\d+$/.test(value)) {
    const accountId = parseAccountId(value);
    return accountId.ok ? { ok: true, value: { kind: 'id', value: accountId.value } } : accountId;
  }
  if (value.includes('@')) {
    const email = parseRequiredEmail(value);
    return email.ok
      ? { ok: true, value: { kind: 'lookup', field: 'email', value: email.value } }
      : email;
  }
  const phone = parseOptionalPhone(value);
  if (phone.ok && phone.value) return { ok: true, value: { kind: 'lookup', field: 'phone', value: phone.value } };
  const displayName = parseDisplayName(value);
  return displayName.ok
    ? { ok: true, value: { kind: 'lookup', field: 'display_name', value: displayName.value } }
    : displayName;
}

export interface NewUserInput {
  displayName: string;
  lastName: string | null;
  firstName: string | null;
  email: string | null;
  phone: string | null;
  role: UserRole;
  withoutAccess: boolean;
  password: string | null;
}

export function parseNewUser(body: Record<string, unknown>): Validation<NewUserInput> {
  const displayName = parseDisplayName(body.displayName);
  if (!displayName.ok) return displayName;
  const lastName = parsePersonName(body.lastName, 'Numele de familie');
  if (!lastName.ok) return lastName;
  const firstName = parsePersonName(body.firstName, 'Prenumele');
  if (!firstName.ok) return firstName;
  const email = parseOptionalEmail(body.email);
  if (!email.ok) return email;
  const phone = parseOptionalPhone(body.phone);
  if (!phone.ok) return phone;
  const role = parseRole(body.role);
  if (!role.ok) return role;
  const withoutAccess = body.withoutAccess === true;
  if (withoutAccess && role.value !== 'enorias') {
    return { ok: false, error: 'Conturile fără acces propriu trebuie să fie de enoriaș.' };
  }
  if (body.withoutAccess !== undefined && typeof body.withoutAccess !== 'boolean') {
    return { ok: false, error: 'Opțiunea de acces propriu nu este validă.' };
  }
  const problem = withoutAccess ? null : passwordProblem(body.password);
  if (problem) return { ok: false, error: problem };
  return {
    ok: true,
    value: {
      displayName: displayName.value,
      lastName: lastName.value,
      firstName: firstName.value,
      email: email.value,
      phone: phone.value,
      role: role.value,
      withoutAccess,
      password: withoutAccess ? null : body.password as string,
    },
  };
}
