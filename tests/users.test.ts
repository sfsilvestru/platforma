import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import {
  parseAccountId,
  parseDisplayName,
  parseGroupName,
  parseGroupMemberIdentifier,
  parseNewUser,
  parseOptionalPhone,
  parseRequiredEmail,
  passwordProblem,
} from '../src/lib/users/validation';
import { generateInvitationToken, hashInvitationToken, invitationEmail, invitationLink, isInvitationToken } from '../src/lib/users/invitation';
import { brevoConfigFromValues, createBrevoProvider } from '../src/lib/email/brevo';
import { sectionFor } from '../src/lib/permissions/routes';

vi.mock('../src/lib/supabase/server', () => ({ createSupabaseAdminClient: vi.fn() }));

const { POST: acceptInvitation } = await import('../src/pages/api/invitatie/accepta');

describe('validarea utilizatorilor noi', () => {
  it('cere un nume vizual cu litere, care nu poate arăta ca un ID, telefon sau e-mail', () => {
    expect(parseDisplayName('  Maria   P. ')).toEqual({ ok: true, value: 'Maria P.' });
    expect(parseDisplayName('100002').ok).toBe(false);
    expect(parseDisplayName('0722123456').ok).toBe(false);
    expect(parseDisplayName('maria@example.test').ok).toBe(false);
    expect(parseDisplayName('M').ok).toBe(false);
  });

  it('aplică politica parolei', () => {
    expect(passwordProblem('scurta1')).toMatch(/cel puțin/);
    expect(passwordProblem('parolabuna1!')).toMatch(/literă mare/);
    expect(passwordProblem('PAROLABUNA1!')).toMatch(/literă mică/);
    expect(passwordProblem('ParolaBuna!!')).toMatch(/cifră/);
    expect(passwordProblem('ParolaBuna12')).toMatch(/simbol/);
    expect(passwordProblem('ParolaBuna12!')).toBeNull();
  });

  it('normalizează e-mailul și telefonul opționale', () => {
    expect(parseRequiredEmail(' Nou@Example.TEST ')).toEqual({ ok: true, value: 'nou@example.test' });
    expect(parseRequiredEmail('').ok).toBe(false);
    expect(parseOptionalPhone('0722 123 456')).toEqual({ ok: true, value: '+40722123456' });
    expect(parseOptionalPhone('')).toEqual({ ok: true, value: null });
    expect(parseOptionalPhone('abc').ok).toBe(false);
  });

  it('validează numele grupului, ID-ul contului și identificatorii exacți', () => {
    expect(parseGroupName('  Familia   Test ')).toEqual({ ok: true, value: 'Familia Test' });
    expect(parseGroupName('12').ok).toBe(false);
    expect(parseAccountId(' 100002 ')).toEqual({ ok: true, value: 100002 });
    expect(parseAccountId('12').ok).toBe(false);
    expect(parseAccountId('100002; drop').ok).toBe(false);
    expect(parseGroupMemberIdentifier('100002')).toEqual({ ok: true, value: { kind: 'id', value: 100002 } });
    expect(parseGroupMemberIdentifier('Nume Exact')).toEqual({ ok: true, value: { kind: 'lookup', field: 'display_name', value: 'Nume Exact' } });
    expect(parseGroupMemberIdentifier('NUME@example.test')).toEqual({ ok: true, value: { kind: 'lookup', field: 'email', value: 'nume@example.test' } });
    expect(parseGroupMemberIdentifier('0722 123 456')).toEqual({ ok: true, value: { kind: 'lookup', field: 'phone', value: '+40722123456' } });
  });

  it('validează întregul formular de creare manuală', () => {
    expect(parseNewUser({ displayName: 'Ion Test', email: '', phone: '', role: 'enorias', password: 'ParolaBuna1!' })).toEqual({
      ok: true,
      value: {
        displayName: 'Ion Test', lastName: null, firstName: null, email: null, phone: null, role: 'enorias',
        withoutAccess: false, password: 'ParolaBuna1!',
      },
    });
    expect(parseNewUser({ displayName: 'Ion Test', lastName: '  Pop  Ionescu ', firstName: 'Ion', role: 'enorias', password: 'ParolaBuna1!' }))
      .toMatchObject({ ok: true, value: { lastName: 'Pop Ionescu', firstName: 'Ion' } });
    expect(parseNewUser({ displayName: 'Ion Test', lastName: '1234', role: 'enorias', password: 'parolabuna1' }).ok).toBe(false);
    expect(parseNewUser({ displayName: 'Ion Test', role: 'admin', password: 'parolabuna1' }).ok).toBe(false);
    expect(parseNewUser({ displayName: 'Ion Test', role: 'enorias', withoutAccess: true })).toMatchObject({
      ok: true, value: { withoutAccess: true, password: null },
    });
    expect(parseNewUser({ displayName: 'Pr. Ion', role: 'preot', withoutAccess: true, password: 'ParolaBuna1!' }).ok).toBe(false);
    expect(parseNewUser({ displayName: 'Ion Test', role: 'enorias', password: 'x' }).ok).toBe(false);
  });
});

describe('invitații', () => {
  it('semnalează explicit formularul complet gol când JavaScript-ul nu validează', async () => {
    const url = new URL('https://platforma.example.test/api/invitatie/accepta');
    const form = new FormData();
    form.set('token', 'a'.repeat(43));
    const request = new Request(url, { method: 'POST', body: form });
    const response = await acceptInvitation({
      request,
      url,
      locals: {},
      redirect: (path: string, status: number) => new Response(null, { status, headers: { Location: path } }),
    } as unknown as Parameters<NonNullable<APIRoute>>[0]);

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toContain('eroare=gol');
  });

  it('generează tokenuri aleatoare de 256 de biți și le hash-uiește', async () => {
    const a = generateInvitationToken();
    const b = generateInvitationToken();
    expect(isInvitationToken(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(await hashInvitationToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(isInvitationToken('scurt')).toBe(false);
    expect(isInvitationToken(`${a}"`)).toBe(false);
  });

  it('construiește linkul și mesajul în română', () => {
    const link = invitationLink('https://platforma.example.test', 'abc_DEF-123');
    expect(link).toBe('https://platforma.example.test/invitatie?token=abc_DEF-123');
    const message = invitationEmail(link, new Date('2026-12-06T10:00:00Z'));
    expect(message.subject).toMatch(/Invitație/);
    expect(message.text).toContain(link);
    expect(message.html).toContain(link);
  });
});

describe('adaptor Brevo', () => {
  it('trimite mesajul cu cheia în antet și raportează erorile', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    const config = { apiKey: 'cheie-test', fromAddress: 'parohie@example.test', fromName: 'Parohie' };
    await createBrevoProvider(config, fetchMock as unknown as typeof fetch)
      .send({ to: 'nou@example.test', subject: 'S', html: '<p>H</p>', text: 'T', tags: ['invitatie'] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init.headers as Record<string, string>)['api-key']).toBe('cheie-test');
    expect(JSON.parse(init.body as string)).toMatchObject({
      to: [{ email: 'nou@example.test' }],
      sender: { email: 'parohie@example.test' },
      tags: ['invitatie'],
    });

    const failing = vi.fn(async () => new Response('{}', { status: 401 }));
    await expect(createBrevoProvider(config, failing as unknown as typeof fetch).send({ to: 'x@example.test', subject: 'S', html: '', text: '' }))
      .rejects.toMatchObject({ status: 401, retryable: false });
    const busy = vi.fn(async () => new Response('{}', { status: 429 }));
    await expect(createBrevoProvider(config, busy as unknown as typeof fetch).send({ to: 'x@example.test', subject: 'S', html: '', text: '' }))
      .rejects.toMatchObject({ status: 429, retryable: true });
  });

  it('construiește configurarea din valorile integrării și refuză câmpurile obligatorii lipsă', () => {
    expect(brevoConfigFromValues(null)).toBeNull();
    expect(brevoConfigFromValues({ apiKey: 'k' })).toBeNull();
    expect(brevoConfigFromValues({ apiKey: 'k', fromAddress: 'a@example.test', fromName: '' }))
      .toEqual({ apiKey: 'k', fromAddress: 'a@example.test', fromName: 'Parohia Sfântul Silvestru' });
  });
});

describe('rute pentru crearea utilizatorilor', () => {
  it('sunt protejate de funcțiile corespunzătoare', () => {
    expect(sectionFor('/api/utilizatori/creare')?.requires).toBe('utilizatori.creare_manuala');
    expect(sectionFor('/api/utilizatori/invitatie')?.requires).toBe('utilizatori.invitare');
    expect(sectionFor('/api/utilizatori/invitatie-revocare')?.requires).toBe('utilizatori.invitare');
    expect(sectionFor('/api/utilizatori/inrolare')?.requires).toBe('utilizatori.invitare');
  });
});
