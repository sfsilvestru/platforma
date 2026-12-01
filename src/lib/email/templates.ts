/** Șabloane comune pentru e-mailurile platformei: aceeași machetă, text simplu și HTML (cu escaping). */
export interface EmailContent {
  subject: string;
  /** Paragrafe de text simplu; în HTML sunt escapate. */
  paragraphs: string[];
  action?: { label: string; url: string };
  /** Text mic după buton (ex. valabilitatea linkului). */
  note?: string;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const PARISH = 'Parohia Sfântul Silvestru';
const FOOTER = 'Mesaj trimis automat de platforma Parohiei Sfântul Silvestru din București. Nu răspundeți la acest e-mail.';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Link invalid în e-mail');
  return parsed.toString();
}

export function renderEmail(content: EmailContent): RenderedEmail {
  const url = content.action ? safeUrl(content.action.url) : null;
  const text = [
    'Bună ziua,',
    '',
    ...content.paragraphs.flatMap((paragraph) => [paragraph, '']),
    ...(content.action && url ? [`${content.action.label}: ${url}`, ''] : []),
    ...(content.note ? [content.note, ''] : []),
    '—',
    FOOTER,
  ].join('\n');

  const paragraphs = content.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('\n');
  const action = content.action && url
    ? `<p><a href="${escapeHtml(url)}" style="display:inline-block;background:#6e2809;color:#fffcf3;padding:12px 20px;border-radius:8px;text-decoration:none">${escapeHtml(content.action.label)}</a></p>
<p style="font-size:14px">Dacă butonul nu funcționează, copiați adresa:<br><span style="word-break:break-all">${escapeHtml(url)}</span></p>`
    : '';
  const note = content.note ? `<p style="font-size:14px;color:#6b5440">${escapeHtml(content.note)}</p>` : '';
  const html = `<!doctype html><html lang="ro"><body style="font-family:Georgia,serif;color:#2a170d;background:#f7f1e1;padding:24px">
<div style="max-width:560px;margin:auto;background:#fffcf3;border:1px solid #dcc9a0;border-radius:12px;padding:24px">
<h1 style="font-size:20px;color:#6e2809;margin-top:0">${PARISH}</h1>
<p>Bună ziua,</p>
${paragraphs}
${action}
${note}
<p style="font-size:12px;color:#6b5440;border-top:1px solid #dcc9a0;padding-top:12px;margin-top:24px">${escapeHtml(FOOTER)}</p>
</div></body></html>`;

  return { subject: content.subject, text, html };
}
