import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';
import { partyLabel } from '../../../lib/mail/addresses';
import {
  findMailbox,
  getMessage,
  loadParsed,
  mailRpcError,
  replyTarget,
  storageUnavailableResponse,
} from '../../../lib/mail/endpoint';
import { formatAddress } from '../../../lib/mail/mime';
import { loadRequestMailStore } from '../../../lib/mail/request-store';
import { sendExternal, senderAddress } from '../../../lib/mail/service';
import { reveal } from '../../../lib/personal-data/cipher';

/** Detaliile unui mesaj: metadate, text (niciodată HTML activ) și lista atașamentelor. */
export const GET: APIRoute = async ({ url, locals }) => {
  const id = url.searchParams.get('id');
  if (!isUuid(id)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { supabase, personalData: cipher } = locals;
  const { row, error } = await getMessage(supabase, id);
  if (error) return mailRpcError(error);
  if (!row) return jsonResponse({ error: 'Mesaj inexistent.' }, 404);
  const box = await findMailbox(supabase, cipher, row.mailbox_id);
  if (!box) return jsonResponse({ error: 'Mesaj inexistent.' }, 404);
  const store = await loadRequestMailStore();
  if (!store) return storageUnavailableResponse();

  let loaded;
  try {
    loaded = await loadParsed(store, row.object_key);
  } catch (failure) {
    console.error('Mesajul nu a putut fi citit', { message: failure instanceof Error ? failure.message : 'necunoscut' });
    return jsonResponse({ error: 'Conținutul mesajului nu poate fi decriptat.' }, 500);
  }
  if (!loaded) return jsonResponse({ error: 'Originalul mesajului lipsește din stocare.' }, 410);
  if (!row.read_at) await supabase.rpc('mail_set_read', { p_ids: [id], p_read: true });

  const [subject, name, email, draftSpec] = await Promise.all([
    reveal(cipher, 'mail_subject', row.subject),
    reveal(cipher, 'display_name', row.party_name),
    reveal(cipher, 'email', row.party_email),
    reveal(cipher, 'mail_meta', row.draft_spec),
  ]);
  const label = partyLabel(name, email, row.party_account_id);
  let draft: unknown = null;
  try {
    draft = draftSpec ? JSON.parse(draftSpec) : null;
  } catch {
    draft = null;
  }
  const { parsed } = loaded;

  return jsonResponse({
    message: {
      id: row.id,
      mailbox_id: row.mailbox_id,
      folder: row.folder,
      direction: row.direction,
      channel: row.channel,
      subject: subject || '(Fără subiect)',
      party: label,
      created_at: row.created_at,
      delivery: row.delivery,
      delivery_error: row.delivery_error,
      can_retry: row.direction === 'trimis' && ['esuat', 'incert'].includes(row.delivery) && row.party_lookup !== null
        && row.delivery_attempts < 5 && row.folder !== 'deleted' && box.canSendExternal,
    },
    from: parsed.from ? formatAddress(parsed.from) : '',
    to: parsed.to.map(formatAddress).join(', '),
    text: parsed.text,
    attachments: parsed.attachments.map((file, index) => ({
      index,
      filename: file.filename,
      content_type: file.contentType,
      size: file.size,
      inline: file.inline,
    })),
    reply: replyTarget(box, row, label, email),
    draft,
  });
};

/** Retrimiterea explicită a unui mesaj extern eșuat sau incert (poate produce duplicate). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (body.action !== 'retry' || !isUuid(body.id)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { supabase, personalData: cipher } = locals;
  if (!cipher) return jsonResponse({ error: 'Criptarea datelor personale nu este configurată.' }, 503);
  const { row, error } = await getMessage(supabase, body.id);
  if (error || !row) return mailRpcError(error);
  const box = await findMailbox(supabase, cipher, row.mailbox_id);
  if (!box?.address || !row.party_email) return jsonResponse({ error: 'Mesajul nu poate fi retrimis.' }, 400);
  const store = await loadRequestMailStore();
  if (!store) return storageUnavailableResponse();
  const loaded = await loadParsed(store, row.object_key);
  if (!loaded) return jsonResponse({ error: 'Originalul mesajului lipsește din stocare.' }, 410);

  const { error: retryError } = await supabase.rpc('mail_retry_delivery', { p_message: row.id });
  if (retryError) return mailRpcError(retryError);
  const { parsed } = loaded;
  const result = await sendExternal(locals.email, {
    from: { address: senderAddress(box), name: parsed.from?.name ?? box.label },
    to: await cipher.open('email', row.party_email),
    subject: parsed.subject,
    text: parsed.text,
    attachments: parsed.attachments.map((file) => ({ filename: file.filename, contentType: file.contentType, content: file.content })),
    messageId: parsed.messageId ?? `<${crypto.randomUUID()}@${box.address.split('@')[1]}>`,
    inReplyTo: parsed.inReplyTo,
    references: parsed.references,
  });
  await supabase.rpc('mail_set_delivery', { p_message: row.id, p_status: result.status, p_error: result.error });
  return jsonResponse({ delivery: result.status, error: result.error });
};
