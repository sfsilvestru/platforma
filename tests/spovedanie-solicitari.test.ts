import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { POST as request } from '../src/pages/api/spovedanie/solicitare';
import { POST as session } from '../src/pages/api/spovedanie/sesiune';

function jsonContext(body: unknown, locals: Record<string, unknown>) {
  const url = new URL('http://localhost:8787/api/spovedanie/solicitare');
  const req = new Request(url, {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { request: req, url, locals } as unknown as Parameters<NonNullable<APIRoute>>[0];
}

describe('solicitări către preot', () => {
  it('criptează mesajul înainte de salvare și refuză mesajele prea scurte sau prea lungi', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'id', error: null });
    const seal = vi.fn().mockResolvedValue('pd1.aXY.Y2lwaGVy');
    const locals = { supabase: { rpc }, personalData: { seal } };

    const ok = await request?.(jsonContext({ actiune: 'trimite', preot: 'alexandru_gherasim', mesaj: '  Aș putea veni sâmbătă.  ' }, locals));
    expect(ok?.status).toBe(200);
    expect(seal).toHaveBeenCalledWith('confession_request', 'Aș putea veni sâmbătă.');
    expect(rpc).toHaveBeenCalledWith('send_confession_request', { p_priest_key: 'alexandru_gherasim', p_message: 'pd1.aXY.Y2lwaGVy' });

    rpc.mockClear();
    expect((await request?.(jsonContext({ actiune: 'trimite', preot: 'alexandru_gherasim', mesaj: 'da' }, locals)))?.status).toBe(400);
    expect((await request?.(jsonContext({ actiune: 'trimite', preot: 'alexandru_gherasim', mesaj: 'ă'.repeat(301) }, locals)))?.status).toBe(400);
    expect((await request?.(jsonContext({ actiune: 'trimite', preot: 'Preot X', mesaj: 'Mesaj valid' }, locals)))?.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('semnalează limita de solicitări', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '54000' } });
    const locals = { supabase: { rpc }, personalData: { seal: vi.fn().mockResolvedValue('pd1.aXY.Y2lwaGVy') } };
    const limited = await request?.(jsonContext({ actiune: 'trimite', preot: 'alexandru_gherasim', mesaj: 'Încă o solicitare' }, locals));
    expect(limited?.status).toBe(429);
  });

  it('marchează o solicitare rezolvată', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const id = '33333333-3333-4333-8333-333333333333';
    const response = await request?.(jsonContext({ actiune: 'rezolva', cerere: id, rezolvat: true }, { supabase: { rpc } }));
    expect(response?.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('resolve_confession_request', { p_request: id, p_resolved: true });
  });
});

describe('chemarea înlocuitorului', () => {
  it('înlocuitorul confirmă chemarea după loc', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const slot = '11111111-1111-4111-8111-111111111111';
    const url = new URL('http://localhost:8787/api/spovedanie/sesiune');
    const req = new Request(url, {
      method: 'POST',
      headers: { Origin: url.origin, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ preot: 'alexandru_gherasim', interval: slot, loc: '3', actiune: 'vazut-chemare' }),
    });
    const response = await session?.({ request: req, url, locals: { supabase: { rpc } } } as unknown as Parameters<NonNullable<APIRoute>>[0]);
    expect(response?.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mark_confession_call_seen', { p_slot: slot, p_seat: 3 });
  });

  it('ascunde chemarea doar pentru contul curent', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const slot = '11111111-1111-4111-8111-111111111111';
    const url = new URL('http://localhost:8787/api/spovedanie/sesiune');
    const req = new Request(url, {
      method: 'POST',
      headers: { Origin: url.origin, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ preot: 'alexandru_gherasim', interval: slot, loc: '2', actiune: 'ascunde-chemare' }),
    });
    const response = await session?.({ request: req, url, locals: { supabase: { rpc } } } as unknown as Parameters<NonNullable<APIRoute>>[0]);
    expect(response?.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('hide_confession_call', { p_slot: slot, p_seat: 2 });
  });
});
