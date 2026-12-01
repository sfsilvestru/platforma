import PostalMime from 'postal-mime';

/** Construirea și citirea mesajelor MIME (.eml): același format pentru stocare, trimitere și descărcare. */

export const MAX_COMPOSE_BYTES = 20_000_000;
export const MAX_INBOUND_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;

export interface MimeAddress {
  address: string;
  name?: string | null;
}

export interface MimeAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
}

export interface MimeInput {
  from: MimeAddress;
  to: MimeAddress[];
  replyTo?: MimeAddress;
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly MimeAttachment[];
  messageId: string;
  inReplyTo?: string | null;
  references?: readonly string[];
  date?: Date;
  /** Antete suplimentare `X-…` (ex. canalul intern). */
  headers?: Record<string, string>;
}

export interface ParsedAttachment {
  filename: string;
  contentType: string;
  size: number;
  inline: boolean;
  content: Uint8Array;
}

export interface ParsedMail {
  from: MimeAddress | null;
  to: MimeAddress[];
  subject: string;
  text: string;
  html: string | null;
  date: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  headers: Map<string, string>;
  attachments: ParsedAttachment[];
}

const encoder = new TextEncoder();
const CONTENT_TYPE_RE = /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,96}$/;
const MESSAGE_ID_RE = /^<[^<>\s@]+@[^<>\s@]+>$/;

export function safeContentType(value: string | null | undefined): string {
  const type = (value ?? '').split(';')[0].trim().toLowerCase();
  return CONTENT_TYPE_RE.test(type) ? type : 'application/octet-stream';
}

export function safeFilename(value: string | null | undefined, fallback = 'atasament'): string {
  const name = (value ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim().slice(0, 180);
  return name || fallback;
}

export function newMessageId(domain: string): string {
  return `<${crypto.randomUUID()}@${domain}>`;
}

export function isMessageId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 998 && MESSAGE_ID_RE.test(value);
}

export function toBase64(data: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < data.length; offset += 0x8000) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function wrapBase64(data: Uint8Array): string {
  return (toBase64(data).match(/.{1,76}/g) ?? []).join('\r\n');
}

function stripLineBreaks(value: string): string {
  return value.replace(/[\r\n\u0000]+/g, ' ');
}

/** Codificare RFC 2047 (UTF-8, base64), în cuvinte scurte, fără a rupe caracterele. */
export function encodeHeaderWord(value: string): string {
  const clean = stripLineBreaks(value);
  if (/^[\x20-\x7e]*$/.test(clean) && !clean.includes('=?')) return clean;
  const words: string[] = [];
  let chunk = '';
  for (const character of clean) {
    if (encoder.encode(chunk + character).length > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${toBase64(encoder.encode(word))}?=`).join('\r\n ');
}

export function formatAddress({ address, name }: MimeAddress): string {
  const display = name ? stripLineBreaks(name).trim() : '';
  if (!display) return address;
  if (/^[\x20-\x7e]*$/.test(display)) return `"${display.replace(/["\\]/g, '\\$&')}" <${address}>`;
  return `${encodeHeaderWord(display)} <${address}>`;
}

function formatDate(date: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${days[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}

function boundary(): string {
  return `=_silvestru_${crypto.randomUUID().replace(/-/g, '')}`;
}

function filenameParameters(filename: string): string {
  const name = safeFilename(filename);
  // Ca Gmail/Outlook: cuvânt RFC 2047 în ghilimele, înțeles de clienții uzuali.
  return /^[\x20-\x7e]*$/.test(name) ? `filename="${name}"` : `filename="=?UTF-8?B?${toBase64(encoder.encode(name))}?="`;
}

function textPart(contentType: string, value: string): string {
  return `Content-Type: ${contentType}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapBase64(encoder.encode(value))}\r\n`;
}

export function buildMime(input: MimeInput): Uint8Array {
  if (!isMessageId(input.messageId)) throw new Error('Message-ID invalid.');
  const headers = [
    `From: ${formatAddress(input.from)}`,
    `To: ${input.to.map(formatAddress).join(', ') || 'undisclosed-recipients:;'}`,
    ...(input.replyTo ? [`Reply-To: ${formatAddress(input.replyTo)}`] : []),
    `Subject: ${encodeHeaderWord(input.subject)}`,
    `Date: ${formatDate(input.date ?? new Date())}`,
    `Message-ID: ${input.messageId}`,
    ...(input.inReplyTo && isMessageId(input.inReplyTo) ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    ...(input.references?.length ? [`References: ${input.references.filter(isMessageId).join(' ')}`] : []),
    ...Object.entries(input.headers ?? {})
      .filter(([key]) => /^X-[A-Za-z0-9-]{1,60}$/.test(key))
      .map(([key, value]) => `${key}: ${encodeHeaderWord(value)}`),
    'MIME-Version: 1.0',
  ];

  const body = input.html
    ? (() => {
        const alternative = boundary();
        return {
          type: `multipart/alternative; boundary="${alternative}"`,
          content: `--${alternative}\r\n${textPart('text/plain', input.text)}--${alternative}\r\n${textPart('text/html', input.html)}--${alternative}--\r\n`,
        };
      })()
    : null;

  const attachments = input.attachments ?? [];
  let content: string;
  if (!attachments.length) {
    content = body
      ? `${headers.join('\r\n')}\r\nContent-Type: ${body.type}\r\n\r\n${body.content}`
      : `${headers.join('\r\n')}\r\n${textPart('text/plain', input.text)}`;
  } else {
    const mixed = boundary();
    const parts = [
      body ? `Content-Type: ${body.type}\r\n\r\n${body.content}` : textPart('text/plain', input.text),
      ...attachments.map((attachment) => {
        const type = safeContentType(attachment.contentType);
        const clean = safeFilename(attachment.filename);
        const name = /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${toBase64(encoder.encode(clean))}?=`;
        return `Content-Type: ${type}; name="${name}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${filenameParameters(attachment.filename)}\r\n\r\n${wrapBase64(attachment.content)}\r\n`;
      }),
    ];
    content = `${headers.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${mixed}"\r\n\r\n${parts.map((part) => `--${mixed}\r\n${part}`).join('')}--${mixed}--\r\n`;
  }
  return encoder.encode(content);
}

/** Dimensiunea aproximativă după codificarea base64 (verificată înainte de construire). */
export function estimateMimeBytes(text: string, attachments: readonly { size: number }[]): number {
  const encoded = (bytes: number) => Math.ceil(bytes / 3) * 4 * (78 / 76);
  return Math.ceil(encoded(encoder.encode(text).length) * 2 + attachments.reduce((total, file) => total + encoded(file.size) + 512, 4096));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text simplu dintr-un corp HTML; HTML-ul nu se afișează niciodată activ. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
      if (code[0] === '#') {
        const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
      }
      return ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return `<!doctype html><html lang="ro"><body><div style="font-family:Georgia,serif;font-size:15px;line-height:1.6;white-space:pre-wrap">${escaped}</div></body></html>`;
}

function toBytes(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof content === 'string') return encoder.encode(content);
  return content instanceof Uint8Array ? content : new Uint8Array(content);
}

export async function parseMime(raw: Uint8Array): Promise<ParsedMail> {
  const email = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
  const mailbox = (value: unknown): MimeAddress | null => {
    const address = value as { address?: string; name?: string } | undefined;
    return address?.address ? { address: address.address, name: address.name || null } : null;
  };
  const html = email.html ?? null;
  return {
    from: mailbox(email.from),
    to: (email.to ?? []).flatMap((entry) => (entry.group ? entry.group : [entry])).map(mailbox).filter((entry) => entry !== null),
    subject: email.subject?.trim() ?? '',
    text: email.text?.trim() || (html ? htmlToText(html) : ''),
    html,
    date: email.date ?? null,
    messageId: isMessageId(email.messageId) ? email.messageId : null,
    inReplyTo: isMessageId(email.inReplyTo?.trim()) ? email.inReplyTo!.trim() : null,
    references: (email.references ?? '').split(/\s+/).filter(isMessageId).slice(-20),
    headers: new Map(email.headers.map((header) => [header.key, header.value])),
    attachments: email.attachments.map((attachment, index) => {
      const content = toBytes(attachment.content);
      return {
        filename: safeFilename(attachment.filename, `atasament-${index + 1}`),
        contentType: safeContentType(attachment.mimeType),
        size: content.byteLength,
        inline: attachment.disposition === 'inline',
        content,
      };
    }),
  };
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
