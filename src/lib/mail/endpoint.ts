import type { SupabaseClient } from '@supabase/supabase-js';
import { jsonResponse, rpcErrorResponse } from '../http';
import { reveal, type PersonalDataCipher } from '../personal-data/cipher';
import { partyLabel } from './addresses';
import { parseMime, type ParsedMail } from './mime';
import { loadMyMailboxes, type DeliveryStatus, type MailboxView } from './service';
import type { MailObjectStore } from './storage';

/** Elemente comune endpointurilor `/api/corespondenta/*`. */

export const STANDARD_FOLDERS = [
  { id: 'inbox', name: 'Primite' },
  { id: 'draft', name: 'Ciorne' },
  { id: 'sent', name: 'Trimise' },
  { id: 'archive', name: 'Arhivă' },
  { id: 'deleted', name: 'Șterse' },
] as const;

export function mailRpcError(error: { code?: string } | null): Response {
  if (error?.code === '23514') {
    return jsonResponse({ error: 'Operația nu este permisă: destinatar blocat sau limită de foldere/ciorne atinsă.' }, 400);
  }
  return rpcErrorResponse(error);
}

export function storageUnavailableResponse(): Response {
  console.error('Stocarea corespondenței lipsește (MAIL_STORAGE / MAIL_ENCRYPTION_KEY).');
  return jsonResponse({ error: 'Stocarea corespondenței nu este configurată. Contactați developerul.' }, 503);
}

export async function findMailbox(
  supabase: SupabaseClient,
  cipher: PersonalDataCipher | null,
  mailboxId: string,
): Promise<MailboxView | null> {
  const { mailboxes } = await loadMyMailboxes(supabase, cipher);
  return mailboxes.find((box) => box.id === mailboxId) ?? null;
}

/** Comparare fără diacritice și majuscule, pentru căutarea în Worker (datele sunt criptate în baza de date). */
export function searchKey(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export interface ListRow {
  id: string;
  folder: string;
  direction: 'primit' | 'trimis';
  channel: 'extern' | 'intern' | 'intern_extern' | 'anunt';
  subject: string;
  party_name: string | null;
  party_email: string | null;
  party_account_id: number | null;
  has_attachments: boolean;
  size_bytes: number;
  read_at: string | null;
  delivery: DeliveryStatus;
  delivery_error: string | null;
  created_at: string;
}

export async function revealListRow(cipher: PersonalDataCipher | null, row: ListRow) {
  const [subject, name, email] = await Promise.all([
    reveal(cipher, 'mail_subject', row.subject),
    reveal(cipher, 'display_name', row.party_name),
    reveal(cipher, 'email', row.party_email),
  ]);
  return {
    id: row.id,
    folder: row.folder,
    direction: row.direction,
    channel: row.channel,
    subject: subject || '(Fără subiect)',
    party: partyLabel(name, email, row.party_account_id),
    has_attachments: row.has_attachments,
    size: row.size_bytes,
    read: row.read_at !== null,
    delivery: row.delivery,
    delivery_error: row.delivery_error,
    created_at: row.created_at,
  };
}

export interface MessageRow {
  id: string;
  mailbox_id: string;
  folder: string;
  direction: 'primit' | 'trimis';
  channel: ListRow['channel'];
  subject: string;
  party_name: string | null;
  party_email: string | null;
  party_lookup: string | null;
  party_profile_id: string | null;
  party_account_id: number | null;
  party_mailbox_id: string | null;
  party_mailbox_kind: 'parohie' | 'preot' | 'intern' | null;
  party_has_email: boolean;
  object_key: string;
  size_bytes: number;
  has_attachments: boolean;
  rfc_message_id: string | null;
  thread_id: string;
  draft_spec: string | null;
  read_at: string | null;
  delivery: DeliveryStatus;
  delivery_error: string | null;
  delivery_attempts: number;
  created_at: string;
}

export async function getMessage(supabase: SupabaseClient, id: string): Promise<{ row: MessageRow | null; error: { code?: string } | null }> {
  const { data, error } = await supabase.rpc('mail_get', { p_message: id });
  return { row: (data as MessageRow[] | null)?.[0] ?? null, error };
}

export async function loadParsed(store: MailObjectStore, objectKey: string): Promise<{ raw: Uint8Array; parsed: ParsedMail } | null> {
  const raw = await store.get(objectKey);
  return raw ? { raw, parsed: await parseMime(raw) } : null;
}

export type ReplyTarget = { type: 'cont' | 'casuta' | 'email'; value: string; label: string };

/** Unde se trimite un răspuns, din perspectiva căsuței care îl compune. */
export function replyTarget(box: MailboxView, row: MessageRow, label: string, email: string | null): ReplyTarget | null {
  if (row.folder === 'draft' || (row.channel === 'anunt' && row.direction === 'trimis')) return null;
  const partyBox = row.party_mailbox_kind === 'preot' || row.party_mailbox_kind === 'parohie';
  if (partyBox && row.party_mailbox_id && (box.kind === 'intern' || !row.party_account_id)) {
    return { type: 'casuta', value: row.party_mailbox_id, label };
  }
  if (row.party_account_id && box.kind !== 'intern') return { type: 'cont', value: String(row.party_account_id), label };
  if (email && box.canSendExternal) return { type: 'email', value: email, label };
  return null;
}
