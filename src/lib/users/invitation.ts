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
  const until = dateFormat.format(expiresAt);
  const subject = 'Invitație – platforma Parohiei Sfântul Silvestru';
  const text = [
    'Bună ziua,',
    '',
    'Ați fost invitat(ă) să vă creați un cont pe platforma Parohiei Sfântul Silvestru din București.',
    `Deschideți linkul de mai jos pentru a vă alege numele de utilizator și parola (valabil până la ${until}):`,
    '',
    link,
    '',
    'Dacă nu așteptați această invitație, puteți ignora mesajul.',
  ].join('\n');
  const html = `<!doctype html><html lang="ro"><body style="font-family:Georgia,serif;color:#2a170d;background:#f7f1e1;padding:24px">
<div style="max-width:560px;margin:auto;background:#fffcf3;border:1px solid #dcc9a0;border-radius:12px;padding:24px">
<h1 style="font-size:20px;color:#6e2809;margin-top:0">Parohia Sfântul Silvestru</h1>
<p>Bună ziua,</p>
<p>Ați fost invitat(ă) să vă creați un cont pe platforma Parohiei Sfântul Silvestru din București.</p>
<p><a href="${link}" style="display:inline-block;background:#6e2809;color:#fffcf3;padding:12px 20px;border-radius:8px;text-decoration:none">Creează contul</a></p>
<p style="font-size:14px">Linkul este valabil până la ${until}. Dacă butonul nu funcționează, copiați adresa:<br><span style="word-break:break-all">${link}</span></p>
<p style="font-size:14px;color:#6b5440">Dacă nu așteptați această invitație, puteți ignora mesajul.</p>
</div></body></html>`;
  return { subject, text, html };
}
