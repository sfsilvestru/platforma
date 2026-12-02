import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { INTERNAL_DOMAIN, normalizeEmail } from '../../../lib/mail/addresses';
import { findMailbox, getMessage, loadParsed, mailRpcError, storageUnavailableResponse } from '../../../lib/mail/endpoint';
import {
  buildMime,
  estimateMimeBytes,
  MAX_ATTACHMENTS,
  MAX_COMPOSE_BYTES,
  newMessageId,
  safeContentType,
  safeFilename,
  type MimeAttachment,
} from '../../../lib/mail/mime';
import { loadRequestMailStore } from '../../../lib/mail/request-store';
import { messageDomain, sendExternal, senderAddress, senderName, storeRaw } from '../../../lib/mail/service';
import { reveal } from '../../../lib/personal-data/cipher';

type RecipientType = 'email' | 'cont' | 'casuta' | 'toti';
type Delivery = 'intern' | 'extern' | 'ambele';

interface Recipient {
  type: RecipientType;
  value: string;
  label: string;
  /** Adresa din antetul `To`. */
  address: string;
  targetProfile: string | null;
  targetMailbox: string | null;
  externalEmail: string | null;
  internal: boolean;
}

const fail = (error: string, status = 400) => jsonResponse({ error }, status);

function field(form: FormData, name: string, max: number): string | null {
  const value = form.get(name);
  if (value === null) return '';
  return typeof value === 'string' && value.length <= max ? value : null;
}

/** Compunere: trimitere internă, externă, ambele sau anunț către toți enoriașii; ori salvare ca ciornă. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return fail('Origine invalidă.', 403);
  const { supabase, personalData: cipher, profile } = locals;
  if (!cipher) return personalDataUnavailableResponse();
  if (!profile) return fail('Neautorizat.', 401);
  const store = await loadRequestMailStore();
  if (!store) return storageUnavailableResponse();

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail('Cerere invalidă.');
  }
  const mailboxId = form.get('mailbox');
  const draft = form.get('action') === 'draft';
  const subject = field(form, 'subject', 300);
  const body = field(form, 'body', 100_000);
  const type = field(form, 'recipient_type', 10) as RecipientType | '' | null;
  const value = field(form, 'recipient', 254)?.trim() ?? null;
  const delivery = (field(form, 'delivery', 10) || 'ambele') as Delivery;
  const replyTo = form.get('reply_to') || null;
  const draftId = form.get('draft_id') || null;
  if (!isUuid(mailboxId) || subject === null || body === null || value === null || type === null
    || !['', 'email', 'cont', 'casuta', 'toti'].includes(type) || !['intern', 'extern', 'ambele'].includes(delivery)
    || (replyTo !== null && !isUuid(replyTo)) || (draftId !== null && !isUuid(draftId))) {
    return fail('Cerere invalidă.');
  }
  const box = await findMailbox(supabase, cipher, mailboxId);
  if (!box) return fail('Căsuță inexistentă.', 404);

  // Atașamente: cele păstrate dintr-o ciornă și cele noi.
  const attachments: MimeAttachment[] = [];
  if (draftId) {
    const { row } = await getMessage(supabase, draftId);
    if (!row || row.mailbox_id !== box.id || row.folder !== 'draft') return fail('Ciorna nu mai există.', 409);
    let retained: unknown;
    try {
      retained = JSON.parse(String(form.get('retained') || '[]'));
    } catch {
      return fail('Cerere invalidă.');
    }
    if (!Array.isArray(retained) || retained.length > MAX_ATTACHMENTS || !retained.every((item) => Number.isInteger(item))) return fail('Cerere invalidă.');
    if (retained.length) {
      const loaded = await loadParsed(store, row.object_key);
      for (const index of retained as number[]) {
        const file = loaded?.parsed.attachments[index];
        if (file) attachments.push({ filename: file.filename, contentType: file.contentType, content: file.content });
      }
    }
  }
  const files = form.getAll('attachments').filter((item): item is File => typeof item !== 'string' && item.size > 0);
  if (attachments.length + files.length > MAX_ATTACHMENTS) return fail(`Cel mult ${MAX_ATTACHMENTS} atașamente.`);
  if (estimateMimeBytes(body, [...attachments.map((file) => ({ size: file.content.byteLength })), ...files]) > MAX_COMPOSE_BYTES) {
    return fail('Mesajul depășește 20 MB (inclusiv codificarea atașamentelor).', 413);
  }
  for (const file of files) {
    attachments.push({ filename: safeFilename(file.name), contentType: safeContentType(file.type), content: new Uint8Array(await file.arrayBuffer()) });
  }

  let reply: { rfc: string | null } | null = null;
  if (replyTo) {
    const { row } = await getMessage(supabase, replyTo);
    if (!row || row.mailbox_id !== box.id) return fail('Mesajul la care răspundeți nu mai există.', 409);
    reply = { rfc: row.rfc_message_id };
  }

  // Destinatar.
  let recipient: Recipient | null = null;
  if (type === 'casuta') {
    const { data } = await supabase.rpc('mail_internal_recipients');
    const target = ((data ?? []) as { mailbox_id: string; kind: string; name: string | null; owner_name: string | null }[])
      .find((item) => item.mailbox_id === value);
    if (!target) return fail('Destinatarul nu mai este disponibil.');
    const label = target.kind === 'parohie' ? (target.name ?? 'Parohia') : ((await reveal(cipher, 'display_name', target.owner_name)) ?? 'Preot');
    recipient = { type, value, label, address: `casuta-${value.slice(0, 8)}@${INTERNAL_DOMAIN}`, targetProfile: null, targetMailbox: value, externalEmail: null, internal: true };
  } else if (type === 'cont') {
    if (box.kind === 'intern') return fail('Din căsuța personală se poate scrie doar preoților și parohiei.', 403);
    if (!/^\d{6,9}$/.test(value)) return fail('ID-ul contului are 6 cifre.');
    const { data, error } = await supabase.rpc('mail_resolve_account', { p_mailbox: box.id, p_account: Number(value) });
    if (error) return mailRpcError(error);
    const account = (data as { profile_id: string; display_name: string; email: string | null }[] | null)?.[0];
    if (!account) return fail('Contul nu există sau nu poate primi mesaje.');
    const label = (await reveal(cipher, 'display_name', account.display_name)) ?? `ID ${value}`;
    let email: string | null = null;
    if (delivery !== 'intern' && account.email) {
      try {
        email = await cipher.open('email', account.email);
      } catch {
        email = null;
      }
    }
    if (delivery === 'extern' && !email) return fail('Contul nu are o adresă de e-mail; alegeți livrarea internă.');
    if (email && !box.canSendExternal) return fail('Această căsuță nu poate trimite e-mailuri externe.', 403);
    recipient = {
      type, value, label,
      address: email ?? `cont-${value}@${INTERNAL_DOMAIN}`,
      targetProfile: delivery === 'extern' ? null : account.profile_id,
      targetMailbox: null,
      externalEmail: email,
      internal: delivery !== 'extern',
    };
  } else if (type === 'email') {
    const email = normalizeEmail(value);
    if (!email) return fail('Adresa de e-mail nu este validă.');
    if (!box.canSendExternal) return fail('Această căsuță nu poate trimite e-mailuri externe.', 403);
    recipient = { type, value: email, label: email, address: email, targetProfile: null, targetMailbox: null, externalEmail: email, internal: false };
  } else if (type === 'toti') {
    if (!box.canBroadcast) return fail('Nu aveți permisiunea de a trimite anunțuri.', 403);
    if (delivery !== 'intern' && !box.canSendExternal) return fail('Această căsuță nu poate trimite e-mailuri externe.', 403);
    recipient = { type, value: 'toti', label: 'Toți enoriașii', address: `toti-enoriasii@${INTERNAL_DOMAIN}`, targetProfile: null, targetMailbox: null, externalEmail: null, internal: true };
  }

  if (!draft) {
    if (!recipient) return fail('Alegeți destinatarul.');
    if (!body.trim() && !attachments.length) return fail('Scrieți un mesaj sau adăugați un atașament.');
  }

  const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim() || '(Fără subiect)';
  const from = { address: senderAddress(box), name: senderName(box, profile.display_name) };
  const messageId = newMessageId(messageDomain(box));
  const external = recipient?.type === 'toti' ? delivery !== 'intern' : Boolean(recipient?.externalEmail);
  const raw = buildMime({
    from,
    to: recipient ? [{ address: recipient.address, name: recipient.label === recipient.address ? null : recipient.label }] : [],
    subject: cleanSubject,
    text: body,
    attachments,
    messageId,
    inReplyTo: reply?.rfc ?? null,
    references: reply?.rfc ? [reply.rfc] : [],
    headers: { 'X-Silvestru-Canal': recipient?.type === 'toti' ? 'anunt' : recipient?.internal ? (external ? 'intern-extern' : 'intern') : 'extern' },
  });
  const stored = await storeRaw(store, raw);
  const discard = () => store.delete([stored.key]).catch(() => undefined);
  const sealedSubject = await cipher.seal('mail_subject', cleanSubject);

  if (draft) {
    const spec = JSON.stringify({ type: recipient?.type ?? '', value: recipient?.value ?? '', label: recipient?.label ?? '', delivery, reply_to: replyTo });
    const { data, error } = await supabase.rpc('mail_save_draft', {
      p_mailbox: box.id,
      p_draft: draftId,
      p_message: stored.id,
      p_object_key: stored.key,
      p_size: stored.size,
      p_has_attachments: attachments.length > 0,
      p_subject: sealedSubject,
      p_party_name: recipient ? await cipher.seal('display_name', recipient.label) : null,
      p_draft_spec: await cipher.seal('mail_meta', spec),
      p_reply_to: replyTo,
    });
    if (error) {
      await discard();
      return mailRpcError(error);
    }
    return jsonResponse({ status: 'draft', id: data });
  }

  const sealedSender = await cipher.seal('display_name', from.name);
  if (recipient!.type === 'toti') {
    const { data, error } = await supabase.rpc('mail_record_broadcast', {
      p_mailbox: box.id,
      p_message: stored.id,
      p_object_key: stored.key,
      p_size: stored.size,
      p_has_attachments: attachments.length > 0,
      p_subject: sealedSubject,
      p_sender_name: sealedSender,
      p_party_name: await cipher.seal('display_name', 'Toți enoriașii'),
      p_external: external,
      p_rfc_message_id: messageId,
    });
    if (error) {
      await discard();
      return mailRpcError(error);
    }
    if (draftId) await supabase.rpc('mail_purge', { p_ids: [draftId] });
    const result = (data as { recipients: number; external_recipients: number }[] | null)?.[0];
    return jsonResponse({ status: 'anunt', recipients: result?.recipients ?? 0, external_recipients: result?.external_recipients ?? 0 });
  }

  const target = recipient!;
  const { error } = await supabase.rpc('mail_record_send', {
    p_mailbox: box.id,
    p_message: stored.id,
    p_object_key: stored.key,
    p_size: stored.size,
    p_has_attachments: attachments.length > 0,
    p_subject: sealedSubject,
    p_sender_name: sealedSender,
    p_party_name: target.type === 'email' ? null : await cipher.seal('display_name', target.label),
    p_party_email: target.externalEmail ? await cipher.seal('email', target.externalEmail) : null,
    p_party_lookup: target.externalEmail ? await cipher.lookup('email', target.externalEmail) : null,
    p_target_profile: target.targetProfile,
    p_target_mailbox: target.targetMailbox,
    p_external: target.externalEmail !== null,
    p_rfc_message_id: messageId,
    p_reply_to: replyTo,
    p_draft: draftId,
  });
  if (error) {
    await discard();
    return mailRpcError(error);
  }
  if (!target.externalEmail) return jsonResponse({ status: 'intern', id: stored.id });

  const result = await sendExternal(locals.email, {
    from,
    to: target.externalEmail,
    subject: cleanSubject,
    text: body,
    attachments,
    messageId,
    inReplyTo: reply?.rfc ?? null,
    references: reply?.rfc ? [reply.rfc] : [],
  });
  await supabase.rpc('mail_set_delivery', { p_message: stored.id, p_status: result.status, p_error: result.error });
  return jsonResponse({ status: result.status, error: result.error, id: stored.id, internal: target.internal });
};
