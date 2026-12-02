import { renderEmail } from '../email/templates';

export const INVITATION_VALID_DAYS = 7;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Token aleator de 256 de biți pentru link; în baza de date se păstrează doar hash-ul. */
export function generateInvitationToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isInvitationToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export async function hashInvitationToken(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

export function invitationLink(origin: string, token: string): string {
  return `${origin}/invitatie?token=${encodeURIComponent(token)}`;
}

const dateFormat = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Bucharest' });

export function invitationEmail(link: string, expiresAt: Date) {
  return renderEmail({
    subject: 'Invitație – platforma Parohiei Sfântul Silvestru',
    paragraphs: [
      'Ați fost invitat(ă) să vă creați un cont pe platforma Parohiei Sfântul Silvestru din București.',
      `Deschideți linkul de mai jos pentru a vă alege numele de utilizator și parola (valabil până la ${dateFormat.format(expiresAt)}).`,
    ],
    action: { label: 'Creează contul', url: link },
    note: 'Dacă nu așteptați această invitație, puteți ignora mesajul.',
  });
}

/** Anunțul pentru un cont creat cu parolă inițială: parola nu se trimite, ci se află de la parohie. */
export function accountNoticeEmail(loginLink: string, displayName: string, accountId: number) {
  return renderEmail({
    subject: 'Contul dumneavoastră – platforma Parohiei Sfântul Silvestru',
    paragraphs: [
      'Pentru dumneavoastră a fost creat un cont pe platforma Parohiei Sfântul Silvestru din București.',
      `Nume de utilizator: ${displayName} (ID cont: ${accountId}).`,
      'Parola inițială o aflați de la reprezentanții parohiei. După autentificare o puteți schimba din Profil → Securitate.',
    ],
    action: { label: 'Autentificare', url: loginLink },
    note: 'Dacă nu ați solicitat un cont, puteți ignora mesajul sau puteți anunța parohia.',
  });
}
