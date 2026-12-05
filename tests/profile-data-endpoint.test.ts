import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { createPersonalDataCipher } from '../src/lib/personal-data/cipher';

const adminRpc = vi.fn();
vi.mock('../src/lib/supabase/server', () => ({ createSupabaseAdminClient: () => ({ rpc: adminRpc }) }));

const { POST } = await import('../src/pages/api/profil/date');

// Cheie fictivă, doar pentru teste.
const cipher = createPersonalDataCipher(Buffer.alloc(32, 5).toString('base64'));
type Context = Parameters<NonNullable<APIRoute>>[0];
const PROFILE_ID = '00000000-0000-4000-8000-000000000031';

async function call(fields: Record<string, string>, verifyPassword = vi.fn().mockResolvedValue('ok')) {
  const stored = {
    display_name_lookup: await cipher.lookup('display_name', 'Ana Test'),
    email_lookup: await cipher.lookup('email', 'ana@example.test'),
    phone_lookup: null,
  };
  const maybeSingle = vi.fn().mockResolvedValue({ data: stored, error: null });
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  const supabase = { rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) };
  const url = new URL('http://localhost:8787/api/profil/date');
  const request = new Request(url, {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ nume_familie: 'Popescu', prenume: 'Ana', email: 'ana@example.test', ...fields }),
  });
  const locals = { supabase, personalData: cipher, profile: { id: PROFILE_ID }, auth: { verifyPassword } };
  const response = await POST({ request, url, locals } as unknown as Context);
  return { response, rpc, verifyPassword };
}

describe('endpoint date personale profil', () => {
  it('numele de familie și prenumele se salvează cu sesiunea, fără parolă', async () => {
    adminRpc.mockReset();
    const { response, rpc, verifyPassword } = await call({ nume: 'ana test' });
    expect(response.headers.get('Location')).toBe('http://localhost:8787/profil?stare=date-salvate#date-personale');
    expect(verifyPassword).not.toHaveBeenCalled();
    expect(adminRpc).not.toHaveBeenCalled();
    const [name, params] = rpc.mock.calls[0] as [string, Record<string, string | null>];
    expect(name).toBe('update_my_personal_data');
    expect(await cipher.open('last_name', params.p_last_name ?? '')).toBe('Popescu');
    expect(JSON.stringify(params)).not.toMatch(/Popescu|example/);
  });

  it('schimbarea unui identificator cere parola curentă și se scrie prin server', async () => {
    adminRpc.mockReset().mockResolvedValue({ data: null, error: null });
    const missing = await call({ nume: 'Ana Noua' });
    expect(missing.response.headers.get('Location')).toContain('stare=date-parola');
    expect(missing.rpc).not.toHaveBeenCalled();

    const wrong = await call({ nume: 'Ana Noua', parola_curenta: 'gresita123' }, vi.fn().mockResolvedValue('invalid'));
    expect(wrong.response.headers.get('Location')).toContain('stare=date-parola');
    expect(adminRpc).not.toHaveBeenCalled();

    const ok = await call({ nume: 'Ana Noua', telefon: '0722 000 111', parola_curenta: 'ParolaBuna123' });
    expect(ok.verifyPassword).toHaveBeenCalledWith('ParolaBuna123');
    expect(ok.response.headers.get('Location')).toContain('stare=date-salvate');
    const [name, params] = adminRpc.mock.calls[0] as [string, Record<string, string | null>];
    expect(name).toBe('update_profile_identity');
    expect(params.p_profile).toBe(PROFILE_ID);
    expect(await cipher.open('phone', params.p_phone ?? '')).toBe('+40722000111');
    expect(ok.rpc).not.toHaveBeenCalled();
  });

  it('respinge numele lipsă', async () => {
    const { response, rpc } = await call({ nume: 'Ana Test', prenume: '' });
    expect(response.headers.get('Location')).toContain('stare=date-prenume');
    expect(rpc).not.toHaveBeenCalled();
  });
});
