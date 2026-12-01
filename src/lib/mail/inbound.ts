import type { SupabaseClient } from '@supabase/supabase-js';
import type { EmailService } from '../email/service';
import { reveal, type PersonalDataCipher } from '../personal-data/cipher';
import { INTERNAL_DOMAIN, normalizeEmail, parseRelaySubject, splitAddress } from './addresses';
import { buildMime, MAX_COMPOSE_BYTES, MAX_INBOUND_BYTES, newMessageId, parseMime, sha256Hex, type ParsedMail } from './mime';
import { sendExternal, storeRaw } from './service';
import type { MailObjectStore } from './storage';

/**
 * Recepția e-mailurilor externe, independentă de furnizor: adaptorul (azi Cloudflare Email Routing, vezi
 * `cloudflare-inbound.ts`) transmite plicul SMTP și conținutul brut, apoi aplică rezultatul (salvare, redirecționare
 * către adresa privată verificată sau respingere). Rulează cu clientul cu cheia secretă, fără sesiune de utilizator.
 */
export interface InboundDeps {
  admin: SupabaseClient;
  store: MailObjectStore | null;
  cipher: PersonalDataCipher | null;
  email: EmailService;
}

export interface InboundEnvelope {
  from: string;
  to: string;
  size: number;
  /** DMARC trecut pentru domeniul expeditorului (verificat de adaptor). */
  authenticated: boolean;
  readRaw(): Promise<Uint8Array>;
}

export type InboundOutcome =
  | { action: 'stored' | 'duplicate'; forwardTo: string | null }
  | { action: 'forward-only'; forwardTo: string }
  | { action: 'relayed' }
  | { action: 'reject'; reason: string };

interface InboundSettings {
  domain: string | null;
  relay_local: string;
  inbound_enabled: boolean;
}

const reject = (reason: string): InboundOutcome => ({ action: 'reject', reason });

async function seal(cipher: PersonalDataCipher, field: 'display_name' | 'mail_subject', value: string | null | undefined, max: number) {
  const clean = value?.replace(/[\r\n]+/g, ' ').trim().slice(0, max);
  return clean ? cipher.seal(field, clean) : null;
}

export async function processInbound(deps: InboundDeps, envelope: InboundEnvelope): Promise<InboundOutcome> {
  const { admin, cipher } = deps;
  if (!cipher) throw new Error('PERSONAL_DATA_ENCRYPTION_KEY lipsește.');
  const { data: settingsRows, error: settingsError } = await admin.rpc('mail_inbound_settings');
  if (settingsError) throw new Error(`Setările corespondenței nu sunt disponibile (${settingsError.code ?? 'necunoscut'}).`);
  const settings = (settingsRows as InboundSettings[] | null)?.[0];
  if (!settings?.inbound_enabled || !settings.domain) return reject('Recepția e-mailurilor nu este activă.');

  const to = normalizeEmail(envelope.to);
  const from = normalizeEmail(envelope.from);
  if (!to) return reject('Destinatar invalid.');
  const { local, domain } = splitAddress(to);
  if (domain !== settings.domain) return reject('Domeniu necunoscut.');
  if (local === settings.relay_local) return relay(deps, cipher, settings.domain, envelope, from);
  if (!from) return reject('Expeditor invalid.');

  const [localLookup, senderLookup] = await Promise.all([cipher.lookup('email', local), cipher.lookup('email', from)]);
  const { data: routes, error: routeError } = await admin.rpc('mail_inbound_route', {
    p_local_lookup: localLookup,
    p_sender_lookup: senderLookup,
  });
  if (routeError) throw new Error(`Rutarea nu este disponibilă (${routeError.code ?? 'necunoscut'}).`);
  const route = (routes as { mailbox_id: string; forward_address: string | null; contact_status: string | null }[] | null)?.[0];
  if (!route) return reject('Adresă inexistentă.');
  if (route.contact_status === 'blocat') return reject('Mesajul a fost refuzat de destinatar.');
  const spam = route.contact_status === 'spam';
  const forwardTo = route.forward_address && !spam ? await cipher.open('email', route.forward_address) : null;

  if (envelope.size > MAX_INBOUND_BYTES || !deps.store) {
    if (forwardTo) return { action: 'forward-only', forwardTo };
    return reject(deps.store ? 'Mesaj prea mare.' : 'Căsuța nu poate primi mesaje momentan.');
  }

  try {
    const raw = await envelope.readRaw();
    const parsed = await parseMime(raw);
    const partyEmail = normalizeEmail(parsed.from?.address) ?? from;
    const stored = await storeRaw(deps.store, raw);
    const [subject, partyName, sealedEmail, partyLookup, hash] = await Promise.all([
      cipher.seal('mail_subject', parsed.subject.replace(/[\r\n]+/g, ' ').slice(0, 300) || '(Fără subiect)'),
      seal(cipher, 'display_name', parsed.from?.name, 120),
      cipher.seal('email', partyEmail),
      cipher.lookup('email', partyEmail),
      sha256Hex(raw),
    ]);
    const { data: id, error } = await admin.rpc('mail_ingest', {
      p_mailbox: route.mailbox_id,
      p_message: stored.id,
      p_object_key: stored.key,
      p_size: stored.size,
      p_has_attachments: parsed.attachments.length > 0,
      p_subject: subject,
      p_party_name: partyName,
      p_party_email: sealedEmail,
      p_party_lookup: partyLookup,
      p_rfc_message_id: parsed.messageId,
      p_in_reply_to: parsed.inReplyTo,
      p_content_hash: hash,
      p_folder: spam ? 'deleted' : 'inbox',
    });
    if (error || !id) {
      await deps.store.delete([stored.key]);
      if (error) throw new Error(`Mesajul nu a putut fi indexat (${error.code ?? 'necunoscut'}).`);
      return { action: 'duplicate', forwardTo: null };
    }
    return { action: 'stored', forwardTo };
  } catch (error) {
    // Dacă arhivarea eșuează, mesajul ajunge totuși la titular prin redirecționare.
    if (forwardTo) {
      console.error('Arhivarea e-mailului a eșuat; se folosește redirecționarea', { message: error instanceof Error ? error.message : 'necunoscut' });
      return { action: 'forward-only', forwardTo };
    }
    throw error;
  }
}

/** Mesaj de la adresa privată verificată a unui preot către adresa de redirecționare: se trimite în numele căsuței lui. */
async function relay(
  deps: InboundDeps,
  cipher: PersonalDataCipher,
  domain: string,
  envelope: InboundEnvelope,
  from: string | null,
): Promise<InboundOutcome> {
  if (!from || !envelope.authenticated) {
    return reject('Doar adresa privată verificată a unui preot poate trimite prin această adresă.');
  }
  const { data: senders, error: senderError } = await deps.admin.rpc('mail_relay_sender', {
    p_forward_lookup: await cipher.lookup('email', from),
  });
  if (senderError) throw new Error(`Expeditorul nu poate fi verificat (${senderError.code ?? 'necunoscut'}).`);
  const sender = (senders as { mailbox_id: string; owner_profile_id: string; owner_name: string; local_part: string }[] | null)?.[0];
  if (!sender) return reject('Doar adresa privată verificată a unui preot poate trimite prin această adresă.');
  if (envelope.size > MAX_COMPOSE_BYTES) return reject('Mesaj prea mare (maximum 20 MB).');
  if (!deps.store) return reject('Stocarea corespondenței nu este configurată.');

  const parsed = await parseMime(await envelope.readRaw());
  const spec = parseRelaySubject(parsed.subject);
  if (!spec) return reject('Subiectul trebuie să înceapă cu [ID cont], [ID cont intern] sau [adresa@exemplu.ro].');

  const ownerName = (await reveal(cipher, 'display_name', sender.owner_name)) ?? 'Preot';
  const fromAddress = `${await cipher.open('email', sender.local_part)}@${domain}`;

  let targetProfile: string | null = null;
  let recipientName: string | null = null;
  let recipientEmail: string | null = null;
  if (spec.target.kind === 'cont') {
    const { data, error } = await deps.admin.rpc('mail_resolve_account_as', {
      p_actor: sender.owner_profile_id,
      p_mailbox: sender.mailbox_id,
      p_account: spec.target.accountId,
    });
    const account = (data as { profile_id: string; display_name: string; email: string | null }[] | null)?.[0];
    if (error || !account) return reject('Contul destinatar nu există sau nu poate primi mesaje.');
    targetProfile = account.profile_id;
    recipientName = await reveal(cipher, 'display_name', account.display_name);
    recipientEmail = !spec.internalOnly && account.email ? await cipher.open('email', account.email) : null;
  } else {
    recipientEmail = spec.target.address;
  }

  return sendAsMailbox(deps, cipher, parsed, {
    actor: sender.owner_profile_id,
    mailbox: sender.mailbox_id,
    from: { address: fromAddress, name: ownerName },
    subject: spec.subject,
    targetProfile,
    recipientName,
    recipientEmail,
  });
}

async function sendAsMailbox(
  deps: InboundDeps,
  cipher: PersonalDataCipher,
  parsed: ParsedMail,
  options: {
    actor: string;
    mailbox: string;
    from: { address: string; name: string };
    subject: string;
    targetProfile: string | null;
    recipientName: string | null;
    recipientEmail: string | null;
  },
): Promise<InboundOutcome> {
  const store = deps.store!;
  const messageId = newMessageId(options.from.address.split('@')[1]);
  const attachments = parsed.attachments.map((file) => ({ filename: file.filename, contentType: file.contentType, content: file.content }));
  const raw = buildMime({
    from: options.from,
    to: [{ address: options.recipientEmail ?? `cont@${INTERNAL_DOMAIN}`, name: options.recipientName }],
    subject: options.subject,
    text: parsed.text,
    attachments,
    messageId,
  });
  const stored = await storeRaw(store, raw);
  const [subject, senderName, partyName, partyEmail, partyLookup] = await Promise.all([
    cipher.seal('mail_subject', options.subject.slice(0, 300)),
    cipher.seal('display_name', options.from.name),
    options.recipientName ? cipher.seal('display_name', options.recipientName) : null,
    options.recipientEmail ? cipher.seal('email', options.recipientEmail) : null,
    options.recipientEmail ? cipher.lookup('email', options.recipientEmail) : null,
  ]);
  const { data, error } = await deps.admin.rpc('mail_record_send_as', {
    p_actor: options.actor,
    p_mailbox: options.mailbox,
    p_message: stored.id,
    p_object_key: stored.key,
    p_size: stored.size,
    p_has_attachments: attachments.length > 0,
    p_subject: subject,
    p_sender_name: senderName,
    p_party_name: partyName,
    p_party_email: partyEmail,
    p_party_lookup: partyLookup,
    p_target_profile: options.targetProfile,
    p_target_mailbox: null,
    p_external: options.recipientEmail !== null,
    p_rfc_message_id: messageId,
    p_reply_to: null,
    p_draft: null,
  });
  if (error || !data) {
    await store.delete([stored.key]);
    return reject('Mesajul nu a putut fi trimis (destinatar blocat, limită atinsă sau date invalide).');
  }
  if (options.recipientEmail) {
    const result = await sendExternal(deps.email, {
      from: options.from,
      to: options.recipientEmail,
      subject: options.subject,
      text: parsed.text,
      attachments,
      messageId,
    });
    await deps.admin.rpc('mail_set_delivery_server', { p_message: stored.id, p_status: result.status, p_error: result.error });
  }
  return { action: 'relayed' };
}

/** Șterge din stocare obiectele care nu mai sunt referite de niciun mesaj. */
export async function processMailTrash(admin: SupabaseClient, store: MailObjectStore): Promise<number> {
  const { data, error } = await admin.rpc('mail_trash_claim', { p_limit: 200 });
  if (error) throw new Error(`Curățarea stocării nu este disponibilă (${error.code ?? 'necunoscut'}).`);
  const keys = ((data ?? []) as string[]).filter((key) => typeof key === 'string');
  if (!keys.length) return 0;
  await store.delete(keys);
  await admin.rpc('mail_trash_done', { p_keys: keys });
  return keys.length;
}

interface OutboxRow {
  outbox_id: string;
  message_id: string;
  object_key: string;
  subject: string;
  from_name: string;
  from_local_part: string | null;
  rfc_message_id: string | null;
  recipient_email: string | null;
}

/** Trimiterea externă a anunțurilor, în loturi (Cron Trigger). Fiecare destinatar primește un mesaj separat. */
export async function processMailOutbox(deps: InboundDeps, limit = 40): Promise<number> {
  const { admin, cipher, store } = deps;
  if (!cipher || !store) return 0;
  const { data: settingsRows } = await admin.rpc('mail_inbound_settings');
  const domain = (settingsRows as InboundSettings[] | null)?.[0]?.domain;
  if (!domain) return 0;
  const { data, error } = await admin.rpc('mail_outbox_claim', { p_limit: limit });
  if (error) throw new Error(`Coada anunțurilor nu este disponibilă (${error.code ?? 'necunoscut'}).`);
  const rows = (data ?? []) as OutboxRow[];
  const parsedByKey = new Map<string, Promise<ParsedMail | null>>();
  for (const row of rows) {
    let result: { status: 'acceptat' | 'esuat' | 'incert'; error: string | null };
    try {
      if (!row.recipient_email || !row.from_local_part) {
        result = { status: 'esuat', error: 'Destinatar sau expeditor indisponibil.' };
      } else {
        if (!parsedByKey.has(row.object_key)) {
          parsedByKey.set(row.object_key, store.get(row.object_key).then((raw) => (raw ? parseMime(raw) : null)));
        }
        const parsed = await parsedByKey.get(row.object_key)!;
        if (!parsed) {
          result = { status: 'esuat', error: 'Originalul mesajului lipsește din stocare.' };
        } else {
          const [to, local, name, subject] = await Promise.all([
            cipher.open('email', row.recipient_email),
            cipher.open('email', row.from_local_part),
            cipher.open('display_name', row.from_name),
            cipher.open('mail_subject', row.subject),
          ]);
          result = await sendExternal(deps.email, {
            from: { address: `${local}@${domain}`, name },
            to,
            subject,
            text: parsed.text,
            attachments: parsed.attachments.map((file) => ({ filename: file.filename, contentType: file.contentType, content: file.content })),
            messageId: newMessageId(domain),
          });
        }
      }
    } catch (failure) {
      console.error('Anunțul nu a putut fi trimis unui destinatar', { name: failure instanceof Error ? failure.name : 'necunoscut' });
      result = { status: 'incert', error: 'Eroare la pregătirea mesajului.' };
    }
    await admin.rpc('mail_outbox_result', { p_outbox: row.outbox_id, p_status: result.status, p_error: result.error });
  }
  return rows.length;
}
