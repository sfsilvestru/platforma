import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { createPersonalDataCipher, isSealed } from '../src/lib/personal-data/cipher';

vi.mock('../src/lib/supabase/server', () => ({ createSupabaseAdminClient: vi.fn() }));

const { POST: createUser } = await import('../src/pages/api/utilizatori/creare');
const { POST: groupAction } = await import('../src/pages/api/grupuri/index');
const { POST: groupRequest } = await import('../src/pages/api/grupuri/cereri');
const { GET: exportData } = await import('../src/pages/api/cont/export');
const { POST: calendarAction } = await import('../src/pages/api/developer/calendar-preot');
const { POST: enrollment } = await import('../src/pages/api/utilizatori/inrolare');
const { POST: sendInvitation } = await import('../src/pages/api/utilizatori/invitatie');
const { POST: sendNotice } = await import('../src/pages/api/utilizatori/anunt');
const { POST: deleteJournal } = await import('../src/pages/api/developer/jurnal');
const { POST: groupManagement } = await import('../src/pages/api/grupuri/gestionare');
const { POST: updateUser } = await import('../src/pages/api/utilizatori/modificare');

// Cheie fictivă, doar pentru teste.
const cipher = createPersonalDataCipher(Buffer.alloc(32, 3).toString('base64'));
type Context = Parameters<NonNullable<APIRoute>>[0];

function jsonContext(path: string, body: unknown, locals: Record<string, unknown>): Context {
  const url = new URL(`http://localhost:8787${path}`);
  const request = new Request(url, {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { request, url, locals } as unknown as Context;
}

describe('endpointuri cu date personale', () => {
  it('modificarea unui utilizator criptează datele și calculează indexurile', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const locals = { supabase: { rpc }, personalData: cipher };
    const profileId = '00000000-0000-4000-8000-000000000001';
    const response = await updateUser(jsonContext('/api/utilizatori/modificare', {
      profileId, displayName: 'Utilizator Fictiv', lastName: 'Popescu', firstName: 'Ana', email: 'fictiv@example.test', phone: '',
    }, locals));
    expect(response.status).toBe(200);
    const [name, params] = rpc.mock.calls[0] as [string, Record<string, string | null>];
    expect(name).toBe('managed_update_profile');
    expect(params.p_profile).toBe(profileId);
    expect(await cipher.open('display_name', params.p_display_name as string)).toBe('Utilizator Fictiv');
    expect(params.p_email_lookup).toBe(await cipher.lookup('email', 'fictiv@example.test'));
    expect(params.p_phone).toBeNull();
    expect((await updateUser(jsonContext('/api/utilizatori/modificare', { profileId: 'x' }, locals))).status).toBe(400);
  });

  it('redenumirea unui grup trimite numele criptat și indexul de unicitate', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const locals = { supabase: { rpc }, personalData: cipher };
    const groupId = '00000000-0000-4000-8000-000000000002';
    expect((await groupAction(jsonContext('/api/grupuri', { action: 'redenumeste', groupId, name: 'Familia Nouă' }, locals))).status).toBe(200);
    expect((await groupManagement(jsonContext('/api/grupuri/gestionare', { action: 'redenumeste-grup', groupId, name: 'Grupul Nou' }, locals))).status).toBe(200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['rename_group', 'group_management_rename_group']);
    expect(rpc.mock.calls[0][1].p_name_lookup).toBe(await cipher.lookup('group_name', 'familia noua'));
  });

  it('salvează criptat numele unui calendar de spovedanie', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const locals = { supabase: { rpc }, personalData: cipher };
    const response = await calendarAction(jsonContext('/api/developer/calendar-preot', { action: 'create', name: 'Calendar Fictiv' }, locals));
    expect(response.status).toBe(200);
    expect(rpc.mock.calls[0][0]).toBe('developer_create_confession_calendar');
    expect(await cipher.open('display_name', rpc.mock.calls[0][1].p_name)).toBe('Calendar Fictiv');
    const missingCipher = await calendarAction(jsonContext('/api/developer/calendar-preot', { action: 'rename', priestKey: 'calendar_123', name: 'Alt nume' }, { supabase: { rpc }, personalData: null }));
    expect(missingCipher.status).toBe(503);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('crearea manuală trimite în baza de date doar valori criptate și indexuri', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ profile_id: 'p1', account_id: 100010 }], error: null });
    const ensureAccount = vi.fn().mockResolvedValue(undefined);
    const response = await createUser(jsonContext('/api/utilizatori/creare', {
      displayName: 'Ion Test', email: 'Ion@Example.test', phone: '0722 123 456', role: 'enorias', password: 'ParolaBuna1!',
    }, { supabase: { rpc }, auth: { ensureAccount }, personalData: cipher }));

    expect(response.status).toBe(200);
    const [name, params] = rpc.mock.calls[0] as [string, Record<string, string>];
    expect(name).toBe('create_profile');
    expect(JSON.stringify(params)).not.toMatch(/Ion|example|722/i);
    expect(isSealed(params.p_display_name)).toBe(true);
    expect(await cipher.open('email', params.p_email)).toBe('ion@example.test');
    expect(await cipher.open('phone', params.p_phone)).toBe('+40722123456');
    expect(params.p_email_lookup).toBe(await cipher.lookup('email', 'ion@example.test'));
    expect(ensureAccount).toHaveBeenCalledWith('p1', 'ParolaBuna1!', null);
  });

  it('fără cheie de criptare nu se salvează nimic', async () => {
    const rpc = vi.fn();
    const response = await createUser(jsonContext('/api/utilizatori/creare', {
      displayName: 'Ion Test', role: 'enorias', password: 'ParolaBuna1!',
    }, { supabase: { rpc }, personalData: null }));
    expect(response.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('bifa fără acces creează profilul fără cont tehnic și fără parolă', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ profile_id: 'p1', account_id: 100010 }], error: null });
    const ensureAccount = vi.fn();
    const response = await createUser(jsonContext('/api/utilizatori/creare', {
      displayName: 'Membru Fără Acces', role: 'enorias', withoutAccess: true,
    }, { supabase: { rpc }, auth: { ensureAccount }, personalData: cipher }));
    expect(response.status).toBe(200);
    expect(rpc.mock.calls[0][1].p_without_access).toBe(true);
    expect(ensureAccount).not.toHaveBeenCalled();
  });

  it('numele grupului se criptează, iar ID-ul contului se validează', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'g1', error: null });
    const locals = { supabase: { rpc }, personalData: cipher };
    expect((await groupAction(jsonContext('/api/grupuri', { action: 'creeaza-familie', name: 'Familia Test' }, locals))).status).toBe(200);
    const [name, params] = rpc.mock.calls[0] as [string, { p_name: string; p_name_lookup: string }];
    expect(name).toBe('create_family_group');
    expect(await cipher.open('group_name', params.p_name)).toBe('Familia Test');
    expect(params.p_name_lookup).toBe(await cipher.lookup('group_name', 'familia-test.'));
    expect(await cipher.lookup('group_name', 'Ștefănescu Ana')).toBe(await cipher.lookup('group_name', 'stefanescu_ana'));

    const invalid = await groupAction(jsonContext('/api/grupuri', { action: 'invita', groupId: '00000000-0000-4000-8000-000000000000', accountId: '12' }, locals));
    expect(invalid.status).toBe(400);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('cererea de familie se criptează și se trimite pentru aprobare', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'g1', error: null });
    const response = await groupRequest(jsonContext('/api/grupuri/cereri', {
      action: 'creeaza-familie', groupName: 'Familia în așteptare',
    }, { supabase: { rpc }, personalData: cipher }));
    expect(response.status).toBe(200);
    const [name, params] = rpc.mock.calls[0] as [string, { p_name: string }];
    expect(name).toBe('request_family_group');
    expect(await cipher.open('group_name', params.p_name)).toBe('Familia în așteptare');
  });

  it('ștergerea jurnalului primește doar ID-uri numerice și le transmite RPC-ului developer-only', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const locals = { supabase: { rpc } };
    const response = await deleteJournal(jsonContext('/api/developer/jurnal', { ids: [12, 13] }, locals));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('developer_user_admin_log_delete', { p_ids: [12, 13] });
    expect((await deleteJournal(jsonContext('/api/developer/jurnal', { ids: ['12'] }, locals))).status).toBe(400);
  });

  it('asignarea duhovnicului cere ID valid și apelează RPC-ul managerial', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const response = await groupManagement(jsonContext('/api/grupuri/gestionare', {
      action: 'duhovnic', profileId: '00000000-0000-4000-8000-000000000001', priestKey: 'adrian_argintariu',
    }, { supabase: { rpc } }));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('group_management_set_priest', {
      p_profile: '00000000-0000-4000-8000-000000000001', p_priest_key: 'adrian_argintariu',
    });
  });

  it('exportul decriptează datele pentru persoana vizată', async () => {
    const profileId = '00000000-0000-4000-8000-000000000001';
    const rpc = vi.fn().mockResolvedValue({
      data: {
        profil: { id_cont: 100011, nume_vizual: await cipher.seal('display_name', 'Ana Test'), email: null, telefon: null, duhovnic: await cipher.seal('display_name', 'Preot Fictiv') },
        grupuri: [{ nume: await cipher.seal('group_name', 'Familia Ana') }],
        programari_spovedanie: [{ preot: await cipher.seal('display_name', 'Preot Fictiv') }],
      },
      error: null,
    });
    const url = new URL('http://localhost:8787/api/cont/export');
    const response = await exportData({ url, locals: { supabase: { rpc }, personalData: cipher, profile: { id: profileId } } } as unknown as Context);

    expect(rpc).toHaveBeenCalledWith('personal_data_export', { p_profile: profileId });
    expect(response.headers.get('Content-Disposition')).toContain('date-personale-100011.json');
    const body = await response.json() as { profil: { nume_vizual: string; duhovnic: string }; grupuri: { nume: string }[]; programari_spovedanie: { preot: string }[] };
    expect(body.profil.nume_vizual).toBe('Ana Test');
    expect(body.grupuri[0].nume).toBe('Familia Ana');
    expect(body.profil.duhovnic).toBe('Preot Fictiv');
    expect(body.programari_spovedanie[0].preot).toBe('Preot Fictiv');
  });

  it('adăugarea pentru înrolare cere doar e-mailul și îl trimite criptat', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ profile_id: 'p2', account_id: 100012 }], error: null });
    const response = await enrollment(jsonContext('/api/utilizatori/inrolare', {
      action: 'adauga', email: 'Nou@Example.test', displayName: '', lastName: ' Popescu ', firstName: '', phone: '0722 123 456',
    }, {
      supabase: { rpc }, personalData: cipher,
    }));
    expect(await response.json()).toEqual({ ok: true, accountId: 100012 });
    const [name, params] = rpc.mock.calls[0] as [string, Record<string, string | null>];
    expect(name).toBe('create_enrollment');
    expect(await cipher.open('email', params.p_email ?? '')).toBe('nou@example.test');
    expect(await cipher.open('last_name', params.p_last_name ?? '')).toBe('Popescu');
    expect(await cipher.open('phone', params.p_phone ?? '')).toBe('+40722123456');
    expect(params.p_first_name).toBeNull();
    expect(params.p_display_name).toBeNull();
    expect(params.p_role).toBe('enorias');

    const invalid = await enrollment(jsonContext('/api/utilizatori/inrolare', { action: 'adauga', email: 'nu-e-email' }, { supabase: { rpc }, personalData: cipher }));
    expect(invalid.status).toBe(400);
  });

  it('trimiterea invitației decriptează adresa doar pentru furnizorul de e-mail și anulează la eșec', async () => {
    const profileId = '00000000-0000-4000-8000-000000000002';
    const rpc = vi.fn().mockResolvedValueOnce({
      data: [{ invitation_id: 'i1', email: await cipher.seal('email', 'invitat@example.test'), expires_at: '2026-12-07T10:00:00Z' }],
      error: null,
    }).mockResolvedValue({ data: null, error: null });
    const send = vi.fn().mockRejectedValue(new Error('respins'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await sendInvitation(jsonContext('/api/utilizatori/invitatie', { profileId }, {
      supabase: { rpc }, personalData: cipher, email: { isConfigured: async () => true, send },
    }));

    expect(rpc.mock.calls[0][0]).toBe('send_enrollment_invitation');
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'invitat@example.test', tags: ['invitatie'] });
    expect(response.status).toBe(502);
    expect(rpc).toHaveBeenLastCalledWith('revoke_invitation', { p_invitation: 'i1' });
  });

  it('invitația pentru un cont creat cu parolă conține numele și ID-ul, nu parola, și se consemnează', async () => {
    const profileId = '00000000-0000-4000-8000-000000000003';
    const rpc = vi.fn().mockResolvedValueOnce({
      data: [{
        email: await cipher.seal('email', 'cont@example.test'),
        display_name: await cipher.seal('display_name', 'Ion Cont'),
        account_id: 100020,
      }],
      error: null,
    }).mockResolvedValue({ data: null, error: null });
    const send = vi.fn().mockResolvedValue(undefined);
    const response = await sendNotice(jsonContext('/api/utilizatori/anunt', { profileId }, {
      supabase: { rpc }, personalData: cipher, email: { isConfigured: async () => true, send },
    }));

    expect(response.status).toBe(200);
    expect(rpc.mock.calls[0]).toEqual(['account_notice_target', { p_profile: profileId }]);
    const message = send.mock.calls[0][0] as { to: string; text: string };
    expect(message.to).toBe('cont@example.test');
    expect(message.text).toContain('Ion Cont');
    expect(message.text).toContain('100020');
    expect(message.text).toContain('http://localhost:8787/');
    expect(rpc).toHaveBeenLastCalledWith('record_account_notice', { p_profile: profileId });
  });
});
