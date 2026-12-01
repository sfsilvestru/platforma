/** Validarea adreselor și a destinatarilor din corespondență. */

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/;
const LOCAL_PART_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** Domeniul rezervat folosit în antetele mesajelor strict interne (nu primește e-mail). */
export const INTERNAL_DOMAIN = 'intern.invalid';

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.normalize('NFC').trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

export function normalizeLocalPart(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const local = value.trim().toLowerCase();
  return LOCAL_PART_RE.test(local) && !local.includes('..') ? local : null;
}

export function normalizeDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  return DOMAIN_RE.test(domain) ? domain : null;
}

/** Partea locală fără subadresă (`nume+eticheta` → `nume`) și domeniul. */
export function splitAddress(address: string): { local: string; domain: string } {
  const at = address.lastIndexOf('@');
  return { local: address.slice(0, at).split('+')[0], domain: address.slice(at + 1) };
}

export type RelayTarget = { kind: 'cont'; accountId: number } | { kind: 'email'; address: string };

/**
 * Destinatarul unui mesaj trimis de preot din căsuța privată la adresa de redirecționare: subiectul începe cu
 * `[100023]`, `[100023 intern]` (doar în platformă) sau `[adresa@exemplu.ro]`, eventual după `Re:`/`Fwd:`.
 */
export function parseRelaySubject(subject: string): { target: RelayTarget; internalOnly: boolean; subject: string } | null {
  const match = /^(?:(?:re|fw|fwd|tr)\s*:\s*)*\[([^[\]]+)\]\s*(.*)$/is.exec(subject.trim());
  if (!match) return null;
  const rest = match[2].replace(/[\r\n]+/g, ' ').trim() || '(Fără subiect)';
  const account = /^(\d{6,9})(?:\s+(intern))?$/i.exec(match[1].trim());
  if (account) {
    return { target: { kind: 'cont', accountId: Number(account[1]) }, internalOnly: Boolean(account[2]), subject: rest };
  }
  const address = normalizeEmail(match[1]);
  return address ? { target: { kind: 'email', address }, internalOnly: false, subject: rest } : null;
}

/** Numele afișat al interlocutorului. */
export function partyLabel(name: string | null, email: string | null, accountId: number | string | null): string {
  if (name && email) return `${name} <${email}>`;
  if (name) return accountId ? `${name} (ID ${accountId})` : name;
  return email ?? (accountId ? `ID ${accountId}` : '(necunoscut)');
}
