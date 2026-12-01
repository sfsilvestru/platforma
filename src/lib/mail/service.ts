import type { SupabaseClient } from '@supabase/supabase-js';
import { EmailDeliveryError, EmailNotConfiguredError } from '../email/provider';
import type { EmailService } from '../email/service';
import { reveal, type PersonalDataCipher } from '../personal-data/cipher';
import { INTERNAL_DOMAIN } from './addresses';
import { textToHtml, type MimeAddress, type MimeAttachment } from './mime';
import { objectKeyFor, type MailObjectStore } from './storage';

export type MailboxKind = 'parohie' | 'preot' | 'intern';
export type DeliveryStatus = 'fara' | 'intern' | 'in_asteptare' | 'acceptat' | 'esuat' | 'incert';

export interface MailboxRow {
  mailbox_id: string;
  kind: MailboxKind;
  name: string | null;
  local_part: string | null;
  owner_name: string | null;
  owner_account_id: number | null;
  is_owner: boolean;
  forward_enabled: boolean;
  forward_address: string | null;
  forward_verified: boolean;
  unread: number;
  can_send_external: boolean;
  can_broadcast: boolean;
  domain: string | null;
  relay_address: string | null;
}

export interface MailboxView {
  id: string;
  kind: MailboxKind;
  label: string;
  /** Adresa publică (căsuțele parohiei și ale preoților, după configurarea domeniului). */
  address: string | null;
  isOwner: boolean;
  forwardEnabled: boolean;
  forwardAddress: string | null;
  forwardVerified: boolean;
  unread: number;
  canSendExternal: boolean;
  canBroadcast: boolean;
  /** Adresa la care titularul scrie din căsuța privată, cu destinatarul în subiect. */
  relayAddress: string | null;
}

export async function revealMailboxes(cipher: PersonalDataCipher | null, rows: readonly MailboxRow[]): Promise<MailboxView[]> {
  return Promise.all(
    rows.map(async (row) => {
      const local = await reveal(cipher, 'email', row.local_part);
      const owner = await reveal(cipher, 'display_name', row.owner_name);
      return {
        id: row.mailbox_id,
        kind: row.kind,
        label: row.kind === 'parohie' ? (row.name ?? 'Parohia') : row.kind === 'intern' ? 'Mesajele mele' : (owner ?? 'Căsuță personală'),
        address: local && row.domain && !local.startsWith('[') ? `${local}@${row.domain}` : null,
        isOwner: row.is_owner,
        forwardEnabled: row.forward_enabled,
        forwardAddress: await reveal(cipher, 'email', row.forward_address),
        forwardVerified: row.forward_verified,
        unread: Number(row.unread),
        canSendExternal: row.can_send_external && Boolean(local && row.domain),
        canBroadcast: row.can_broadcast,
        relayAddress: row.relay_address,
      };
    }),
  );
}

export async function loadMyMailboxes(supabase: SupabaseClient, cipher: PersonalDataCipher | null) {
  const { data, error } = await supabase.rpc('mail_my_mailboxes');
  if (error) return { error, mailboxes: [] as MailboxView[] };
  return { error: null, mailboxes: await revealMailboxes(cipher, (data ?? []) as MailboxRow[]) };
}

/** Numele afișat al căsuței ca expeditor (pentru destinatari). */
export function senderName(box: MailboxView, actorName: string): string {
  return box.kind === 'intern' ? actorName : box.label;
}

/** Adresa din antetul `From`; mesajele strict interne folosesc domeniul rezervat `.invalid`. */
export function senderAddress(box: MailboxView): string {
  return box.address ?? `casuta-${box.id.slice(0, 8)}@${INTERNAL_DOMAIN}`;
}

export function messageDomain(box: MailboxView): string {
  return box.address?.split('@')[1] ?? INTERNAL_DOMAIN;
}

export async function storeRaw(store: MailObjectStore, raw: Uint8Array): Promise<{ id: string; key: string; size: number }> {
  const id = crypto.randomUUID();
  const key = objectKeyFor(id);
  await store.put(key, raw);
  return { id, key, size: raw.byteLength };
}

export interface ExternalDelivery {
  from: MimeAddress;
  to: string;
  subject: string;
  text: string;
  attachments: readonly MimeAttachment[];
  messageId: string;
  inReplyTo?: string | null;
  references?: readonly string[];
}

export interface DeliveryResult {
  status: 'acceptat' | 'esuat' | 'incert';
  error: string | null;
}

/** Trimite prin furnizorul activ; „acceptat” nu confirmă livrarea, iar lipsa răspunsului devine „incert”. */
export async function sendExternal(email: EmailService, delivery: ExternalDelivery): Promise<DeliveryResult> {
  try {
    await email.send({
      to: delivery.to,
      from: { address: delivery.from.address, name: delivery.from.name ?? undefined },
      subject: delivery.subject,
      text: delivery.text,
      html: textToHtml(delivery.text),
      attachments: delivery.attachments,
      headers: {
        'Message-ID': delivery.messageId,
        ...(delivery.inReplyTo ? { 'In-Reply-To': delivery.inReplyTo } : {}),
        ...(delivery.references?.length ? { References: delivery.references.join(' ') } : {}),
      },
      tags: ['corespondenta'],
    });
    return { status: 'acceptat', error: null };
  } catch (error) {
    if (error instanceof EmailNotConfiguredError) return { status: 'esuat', error: 'Furnizorul de e-mail nu este configurat.' };
    if (error instanceof EmailDeliveryError) {
      if (error.status === null) return { status: 'incert', error: `${error.provider}: fără răspuns; verificați înainte de retrimitere.` };
      return { status: 'esuat', error: `${error.provider} a refuzat mesajul${error.status ? ` (HTTP ${error.status})` : ''}.` };
    }
    console.error('Trimiterea externă a eșuat', { name: error instanceof Error ? error.name : 'necunoscut' });
    return { status: 'incert', error: 'Eroare neașteptată la trimitere.' };
  }
}
