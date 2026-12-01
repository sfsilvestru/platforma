import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { createPersonalDataCipher, isSealed } from '../src/lib/personal-data/cipher';
import { formatDay, parishToday, parseDelivery, parseMoney, parseMonth, parseServiceInput } from '../src/lib/subscriptions';

vi.mock('../src/lib/supabase/server', () => ({ createSupabaseAdminClient: vi.fn() }));

const { POST: parishionerAction } = await import('../src/pages/api/abonamente/index');
const { POST: managerAction } = await import('../src/pages/api/abonamente/gestionare');

// Cheie fictivă, doar pentru teste.
const cipher = createPersonalDataCipher(Buffer.alloc(32, 5).toString('base64'));
type Context = Parameters<NonNullable<APIRoute>>[0];
const SERVICE = '00000000-0000-4000-8000-000000000010';
const SUBSCRIPTION = '00000000-0000-4000-8000-000000000011';

function jsonContext(path: string, body: unknown, locals: Record<string, unknown>, origin?: string): Context {
  const url = new URL(`http://localhost:8787${path}`);
  const request = new Request(url, {
    method: 'POST',
    headers: { Origin: origin ?? url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { request, url, locals } as unknown as Context;
}

describe('validări abonamente', () => {
  it('sumele în lei devin bani', () => {
    expect(parseMoney('12', 10_000)).toEqual({ ok: true, value: 1200 });
    expect(parseMoney('12,5', 10_000)).toEqual({ ok: true, value: 1250 });
    expect(parseMoney('0.05', 10_000)).toEqual({ ok: true, value: 5 });
    expect(parseMoney('1,234', 10_000).ok).toBe(false);
    expect(parseMoney('-3', 10_000).ok).toBe(false);
    expect(parseMoney('200', 10_000).ok).toBe(false);
  });

  it('luna și livrarea', () => {
    expect(parseMonth('2027-02')).toEqual({ ok: true, value: '2027-02-01' });
    expect(parseMonth('2027-13').ok).toBe(false);
    expect(parseDelivery('ridicare', 'ignorată')).toEqual({ ok: true, value: { delivery: 'ridicare', address: null } });
    expect(parseDelivery('domiciliu', '  Str.  Exemplu 1 ')).toEqual({ ok: true, value: { delivery: 'domiciliu', address: 'Str. Exemplu 1' } });
    expect(parseDelivery('domiciliu', '').ok).toBe(false);
    expect(parseDelivery('curier', null).ok).toBe(false);
  });

  it('serviciul are nume, perioadă și preț valide', () => {
    expect(parseServiceInput({ name: ' Ziarul  Test ', period: 'lunar', price: '5', homeDelivery: true, isActive: true })).toEqual({
      ok: true,
      value: { name: 'Ziarul Test', description: '', period: 'lunar', priceCents: 500, homeDelivery: true, isActive: true },
    });
    expect(parseServiceInput({ name: 'Ziar', period: 'saptamanal', price: '5' }).ok).toBe(false);
    expect(parseServiceInput({ name: 'Ziar', period: 'anual', price: 'gratis' }).ok).toBe(false);
  });

  it('datele calendaristice se afișează fără deplasare de fus orar', () => {
    expect(formatDay('2027-01-31')).toBe('31 ianuarie 2027');
    expect(parishToday(new Date('2027-01-31T22:30:00Z'))).toBe('2027-02-01');
  });
});

describe('endpointuri abonamente', () => {
  it('cererea trimite adresa doar criptată', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'id', error: null });
    const response = await parishionerAction(jsonContext('/api/abonamente', {
      action: 'cere', serviceId: SERVICE, copies: '2', delivery: 'domiciliu', address: 'Str. Exemplu 1',
    }, { supabase: { rpc }, personalData: cipher }));
    expect(response.status).toBe(200);
    const [name, params] = rpc.mock.calls[0] as [string, Record<string, unknown>];
    expect(name).toBe('request_subscription');
    expect(JSON.stringify(params)).not.toContain('Exemplu');
    expect(isSealed(String(params.p_address))).toBe(true);
    expect(await cipher.open('address', String(params.p_address))).toBe('Str. Exemplu 1');
    expect(params).toMatchObject({ p_service: SERVICE, p_copies: 2, p_delivery: 'domiciliu' });
  });

  it('fără cheie de criptare, adresa nu se salvează; ridicarea merge', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'id', error: null });
    const locals = { supabase: { rpc }, personalData: null };
    expect((await parishionerAction(jsonContext('/api/abonamente', { action: 'cere', serviceId: SERVICE, delivery: 'domiciliu', address: 'Str. Exemplu 1' }, locals))).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
    expect((await parishionerAction(jsonContext('/api/abonamente', { action: 'cere', serviceId: SERVICE, delivery: 'ridicare' }, locals))).status).toBe(200);
  });

  it('refuză originea străină și ID-urile invalide', async () => {
    const rpc = vi.fn();
    expect((await managerAction(jsonContext('/api/abonamente/gestionare', { action: 'respinge', subscriptionId: SUBSCRIPTION }, { supabase: { rpc } }, 'https://exemplu.test'))).status).toBe(403);
    expect((await managerAction(jsonContext('/api/abonamente/gestionare', { action: 'plata', subscriptionId: 'x' }, { supabase: { rpc } }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('confirmarea anunță abonatul, iar un e-mail eșuat nu anulează operația', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: await cipher.seal('email', 'abonat@example.test'), error: null });
    const send = vi.fn().mockResolvedValue(undefined);
    const locals = { supabase: { rpc }, personalData: cipher, email: { isConfigured: async () => true, send } };
    const response = await managerAction(jsonContext('/api/abonamente/gestionare', { action: 'aproba', subscriptionId: SUBSCRIPTION, startMonth: '2027-01' }, locals));
    expect(await response.json()).toEqual({ ok: true, emailSent: true });
    expect(rpc).toHaveBeenCalledWith('approve_subscription', { p_subscription: SUBSCRIPTION, p_starts_on: '2027-01-01' });
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'abonat@example.test', tags: ['abonament'] });
    expect(String(send.mock.calls[0][0].text)).not.toMatch(/lei|RON/);

    send.mockRejectedValueOnce(new Error('respins'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = await managerAction(jsonContext('/api/abonamente/gestionare', { action: 'aproba', subscriptionId: SUBSCRIPTION, startMonth: '2027-01' }, locals));
    expect(await failed.json()).toEqual({ ok: true, emailSent: false });
  });

  it('plata se transmite în bani, cu validare', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'p1', error: null });
    const ok = await managerAction(jsonContext('/api/abonamente/gestionare', {
      action: 'plata', subscriptionId: SUBSCRIPTION, periods: '3', amount: '15,00', method: 'numerar', paidOn: '2026-11-30',
    }, { supabase: { rpc } }));
    expect(ok.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('record_subscription_payment', {
      p_subscription: SUBSCRIPTION, p_periods: 3, p_amount_cents: 1500, p_method: 'numerar', p_paid_on: '2026-11-30',
    });
    const invalid = await managerAction(jsonContext('/api/abonamente/gestionare', {
      action: 'plata', subscriptionId: SUBSCRIPTION, periods: '3', amount: '15', method: 'card', paidOn: '2026-11-30',
    }, { supabase: { rpc } }));
    expect(invalid.status).toBe(400);
  });

  it('reamintirile marchează doar mesajele trimise', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({
        data: [
          { subscription_id: 'a', email: await cipher.seal('email', 'unu@example.test') },
          { subscription_id: 'b', email: await cipher.seal('email', 'doi@example.test') },
        ],
        error: null,
      })
      .mockResolvedValue({ data: null, error: null });
    const send = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('respins'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await managerAction(jsonContext('/api/abonamente/gestionare', { action: 'reaminteste', serviceId: SERVICE }, {
      supabase: { rpc }, personalData: cipher, email: { isConfigured: async () => true, send },
    }));
    expect(await response.json()).toEqual({ ok: true, sent: 1, failed: 1 });
    expect(rpc).toHaveBeenLastCalledWith('mark_subscriptions_reminded', { p_subscriptions: ['a'] });
  });
});
