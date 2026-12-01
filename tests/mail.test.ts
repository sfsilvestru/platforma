import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createBrevoProvider } from '../src/lib/email/brevo';
import { createCloudflareProvider } from '../src/lib/email/cloudflare';
import { createEmailService } from '../src/lib/email/service';
import { parseRelaySubject, splitAddress } from '../src/lib/mail/addresses';
import { createMailCipher } from '../src/lib/mail/cipher';
import { hasCloudflareDmarcPass } from '../src/lib/mail/cloudflare-inbound';
import { processInbound } from '../src/lib/mail/inbound';
import { buildMime, htmlToText, parseMime } from '../src/lib/mail/mime';
import { createEncryptedStore, createMemoryStore, objectKeyFor } from '../src/lib/mail/storage';
import { createPersonalDataCipher } from '../src/lib/personal-data/cipher';

// Chei fictive, doar pentru teste.
const MAIL_KEY = Buffer.alloc(32, 7).toString('base64');
const PERSONAL_KEY = Buffer.alloc(32, 9).toString('base64');
const encoder = new TextEncoder();

describe('criptarea fișierelor .eml', () => {
  it('criptează în stocare și leagă conținutul de cheia obiectului', async () => {
    const memory = createMemoryStore();
    const cipher = createMailCipher(MAIL_KEY);
    const store = createEncryptedStore(memory, cipher);
    const key = objectKeyFor('11111111-2222-4333-8444-555555555555');
    const raw = encoder.encode('Subject: Taina\r\n\r\nConținut confidențial');
    await store.put(key, raw);

    const stored = memory.objects.get(key)!;
    expect(new TextDecoder().decode(stored.slice(0, 4))).toBe('MEC1');
    expect(Buffer.from(stored).includes(Buffer.from('confidențial'))).toBe(false);
    expect(new TextDecoder().decode((await store.get(key))!)).toContain('Conținut confidențial');

    await expect(cipher.decrypt(objectKeyFor('11111111-2222-4333-8444-666666666666'), stored)).rejects.toThrow(/decriptat/);
    await expect(createMailCipher(Buffer.alloc(32, 1).toString('base64')).decrypt(key, stored)).rejects.toThrow(/decriptat/);
    await expect(createMailCipher('scurt').encrypt(key, raw)).rejects.toThrow(/MAIL_ENCRYPTION_KEY/);
    expect(() => objectKeyFor('../altceva')).toThrow();
  });
});

describe('MIME', () => {
  it('construiește și citește un mesaj cu diacritice și atașamente', async () => {
    const raw = buildMime({
      from: { address: 'pr.test@parohie.example.test', name: 'Pr. Ștefan Țepeș' },
      to: [{ address: 'enorias@example.test', name: 'Enoriaș' }],
      subject: 'Întâlnire la catehezaă – „important”',
      text: 'Bună ziua,\nVă așteptăm duminică.',
      attachments: [{ filename: 'program săptămânal.pdf', contentType: 'application/pdf', content: encoder.encode('%PDF-1.4 test') }],
      messageId: '<abc@parohie.example.test>',
      inReplyTo: '<prev@example.test>',
      references: ['<prev@example.test>'],
      headers: { 'X-Silvestru-Canal': 'intern', 'Bcc\r\nInjectat': 'x' },
    });
    const text = new TextDecoder().decode(raw);
    expect(text).not.toContain('Injectat');
    const parsed = await parseMime(raw);
    expect(parsed.subject).toBe('Întâlnire la catehezaă – „important”');
    expect(parsed.from).toEqual({ address: 'pr.test@parohie.example.test', name: 'Pr. Ștefan Țepeș' });
    expect(parsed.text).toBe('Bună ziua,\nVă așteptăm duminică.');
    expect(parsed.messageId).toBe('<abc@parohie.example.test>');
    expect(parsed.inReplyTo).toBe('<prev@example.test>');
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]).toMatchObject({ filename: 'program săptămânal.pdf', contentType: 'application/pdf', size: 13 });
  });

  it('elimină rupturile de linie din antete și transformă HTML-ul în text', async () => {
    const raw = buildMime({
      from: { address: 'a@example.test' },
      to: [{ address: 'b@example.test' }],
      subject: 'Subiect\r\nBcc: victima@example.test',
      text: 'x',
      messageId: '<m@example.test>',
    });
    const parsed = await parseMime(raw);
    expect(parsed.subject).toBe('Subiect Bcc: victima@example.test');
    expect(parsed.headers.has('bcc')).toBe(false);
    expect(htmlToText('<p>Unu<br>doi</p><script>alert(1)</script><ul><li>trei &amp; patru</li></ul>')).toBe('Unu\ndoi\n• trei & patru');
  });
});

describe('adrese și destinatarul din subiect', () => {
  it('recunoaște ID-ul contului, varianta internă și adresa', () => {
    expect(parseRelaySubject('Re: [100023] Programare')).toEqual({ target: { kind: 'cont', accountId: 100023 }, internalOnly: false, subject: 'Programare' });
    expect(parseRelaySubject('[100023 intern] Taina')).toMatchObject({ internalOnly: true });
    expect(parseRelaySubject('Fwd: [Cineva@Example.test]')).toEqual({ target: { kind: 'email', address: 'cineva@example.test' }, internalOnly: false, subject: '(Fără subiect)' });
    expect(parseRelaySubject('Fără destinatar')).toBeNull();
    expect(parseRelaySubject('[nu-e-adresa] x')).toBeNull();
    expect(splitAddress('pr.test+eticheta@parohie.example.test')).toEqual({ local: 'pr.test', domain: 'parohie.example.test' });
  });

  it('acceptă DMARC doar din primul rezultat adăugat de Cloudflare', () => {
    const pass = new Headers({ 'Authentication-Results': 'mx.cloudflare.net; dkim=pass header.d=gmail.test; dmarc=pass header.from=gmail.test policy.dmarc=none' });
    expect(hasCloudflareDmarcPass(pass, 'pr@gmail.test')).toBe(true);
    expect(hasCloudflareDmarcPass(pass, 'pr@altul.test')).toBe(false);
    const forged = new Headers({ 'Authentication-Results': 'mx.cloudflare.net; dmarc=fail header.from=gmail.test, evil.test; dmarc=pass header.from=gmail.test' });
    expect(hasCloudflareDmarcPass(forged, 'pr@gmail.test')).toBe(false);
    expect(hasCloudflareDmarcPass(new Headers({ 'Authentication-Results': 'evil.test; dmarc=pass header.from=gmail.test' }), 'pr@gmail.test')).toBe(false);
  });
});

describe('recepția e-mailurilor', () => {
  const personal = createPersonalDataCipher(PERSONAL_KEY);
  const raw = buildMime({
    from: { address: 'cineva@example.test', name: 'Cineva' },
    to: [{ address: 'pr.test@parohie.example.test' }],
    subject: 'Întrebare',
    text: 'Bună ziua',
    messageId: '<x@example.test>',
  });

  function fakeAdmin(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
    const rpc = vi.fn(async (name: string, args: Record<string, unknown> = {}) => ({ data: handlers[name]?.(args) ?? null, error: null }));
    return { admin: { rpc } as unknown as SupabaseClient, rpc };
  }
  const settings = () => [{ domain: 'parohie.example.test', relay_local: 'platforma', inbound_enabled: true }];
  const envelope = (overrides: Partial<Parameters<typeof processInbound>[1]> = {}) => ({
    from: 'cineva@example.test',
    to: 'pr.test@parohie.example.test',
    size: raw.byteLength,
    authenticated: false,
    readRaw: async () => raw,
    ...overrides,
  });
  const email = createEmailService(async () => null);

  it('salvează criptat, indexează metadatele criptate și cere redirecționarea', async () => {
    const memory = createMemoryStore();
    const store = createEncryptedStore(memory, createMailCipher(MAIL_KEY));
    const forward = await personal.seal('email', 'pr@gmail.test');
    const { admin, rpc } = fakeAdmin({
      mail_inbound_settings: settings,
      mail_inbound_route: () => [{ mailbox_id: 'cutie', forward_address: forward, contact_status: null }],
      mail_ingest: (args) => args.p_message,
    });
    const result = await processInbound({ admin, store, cipher: personal, email }, envelope());
    expect(result).toEqual({ action: 'stored', forwardTo: 'pr@gmail.test' });
    expect(memory.objects.size).toBe(1);
    const ingest = rpc.mock.calls.find(([name]) => name === 'mail_ingest')![1] as Record<string, string>;
    expect(ingest.p_subject).toMatch(/^pd1\./);
    expect(await personal.open('mail_subject', ingest.p_subject)).toBe('Întrebare');
    expect(ingest.p_party_lookup).toBe(await personal.lookup('email', 'cineva@example.test'));
    const route = rpc.mock.calls.find(([name]) => name === 'mail_inbound_route')![1] as Record<string, string>;
    expect(route.p_local_lookup).toBe(await personal.lookup('email', 'pr.test'));
  });

  it('respinge adrese necunoscute, expeditori blocați și duplicatele nu rămân în stocare', async () => {
    const memory = createMemoryStore();
    const store = createEncryptedStore(memory, createMailCipher(MAIL_KEY));
    const unknown = fakeAdmin({ mail_inbound_settings: settings, mail_inbound_route: () => [] });
    expect(await processInbound({ admin: unknown.admin, store, cipher: personal, email }, envelope())).toEqual({ action: 'reject', reason: 'Adresă inexistentă.' });
    expect(await processInbound({ admin: unknown.admin, store, cipher: personal, email }, envelope({ to: 'pr.test@alt.example.test' }))).toMatchObject({ action: 'reject' });

    const blocked = fakeAdmin({ mail_inbound_settings: settings, mail_inbound_route: () => [{ mailbox_id: 'cutie', forward_address: null, contact_status: 'blocat' }] });
    expect(await processInbound({ admin: blocked.admin, store, cipher: personal, email }, envelope())).toMatchObject({ action: 'reject' });

    const duplicate = fakeAdmin({ mail_inbound_settings: settings, mail_inbound_route: () => [{ mailbox_id: 'cutie', forward_address: null, contact_status: null }], mail_ingest: () => null });
    expect(await processInbound({ admin: duplicate.admin, store, cipher: personal, email }, envelope())).toEqual({ action: 'duplicate', forwardTo: null });
    expect(memory.objects.size).toBe(0);
  });

  it('mesajele prea mari sunt doar redirecționate; adresa de redirecționare cere DMARC și expeditor verificat', async () => {
    const store = createEncryptedStore(createMemoryStore(), createMailCipher(MAIL_KEY));
    const forward = await personal.seal('email', 'pr@gmail.test');
    const big = fakeAdmin({ mail_inbound_settings: settings, mail_inbound_route: () => [{ mailbox_id: 'cutie', forward_address: forward, contact_status: null }] });
    expect(await processInbound({ admin: big.admin, store, cipher: personal, email }, envelope({ size: 30 * 1024 * 1024 }))).toEqual({ action: 'forward-only', forwardTo: 'pr@gmail.test' });

    const relay = fakeAdmin({ mail_inbound_settings: settings, mail_relay_sender: () => [] });
    const relayEnvelope = envelope({ to: 'platforma@parohie.example.test', from: 'pr@gmail.test' });
    expect(await processInbound({ admin: relay.admin, store, cipher: personal, email }, relayEnvelope)).toMatchObject({ action: 'reject' });
    expect(relay.rpc).not.toHaveBeenCalledWith('mail_relay_sender', expect.anything());
    expect(await processInbound({ admin: relay.admin, store, cipher: personal, email }, { ...relayEnvelope, authenticated: true })).toMatchObject({ action: 'reject' });
  });
});

describe('adaptoarele de trimitere', () => {
  it('Brevo primește expeditorul căsuței, atașamentele și antetele de conversație', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 201 }));
    const provider = createBrevoProvider({ apiKey: 'k', fromAddress: 'platforma@example.test', fromName: 'Parohia' }, fetchImpl as unknown as typeof fetch);
    await provider.send({
      to: 'b@example.test', subject: 'S', html: '<p>x</p>', text: 'x',
      from: { address: 'pr.test@example.test', name: 'Pr. Test' },
      attachments: [{ filename: 'a.txt', contentType: 'text/plain', content: encoder.encode('abc') }],
      headers: { 'Message-ID': '<m@example.test>' },
    });
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.sender).toEqual({ email: 'pr.test@example.test', name: 'Pr. Test' });
    expect(body.attachment).toEqual([{ name: 'a.txt', content: 'YWJj' }]);
    expect(body.headers).toEqual({ 'Message-ID': '<m@example.test>' });
  });

  it('Cloudflare trimite mesajul MIME complet prin binding', async () => {
    const send = vi.fn(async () => undefined);
    const provider = createCloudflareProvider({ fromAddress: 'platforma@example.test', fromName: 'Parohia' }, async () => ({ send }));
    await provider.send({ to: 'b@example.test', subject: 'Salut', html: '<p>x</p>', text: 'x' });
    const [from, to, raw] = send.mock.calls[0] as unknown as [string, string, string];
    expect([from, to]).toEqual(['platforma@example.test', 'b@example.test']);
    expect((await parseMime(encoder.encode(raw))).subject).toBe('Salut');
    await expect(createCloudflareProvider({ fromAddress: 'a@example.test', fromName: 'P' }, async () => null).send({ to: 'b@example.test', subject: 'S', html: '', text: '' })).rejects.toThrow();
  });
});
