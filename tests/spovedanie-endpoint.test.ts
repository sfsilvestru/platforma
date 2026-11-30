import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { POST } from '../src/pages/api/spovedanie/gestionare';
import { POST as reserve } from '../src/pages/api/spovedanie/rezervare';

describe('endpoint gestionare spovedanie', () => {
  it('salvează intervalul minim de rezervare în politica preotului', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const url = new URL('http://localhost:8787/api/spovedanie/gestionare');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        actiune: 'regula-programare',
        preot: 'alexandru_gherasim',
        de_la: '2026-11-30',
        zile_minime: '7',
      }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toContain('stare=regula-salvata');
    expect(rpc).toHaveBeenCalledWith('update_confession_priest_booking_policy', {
      p_priest_key: 'alexandru_gherasim',
      p_minimum_days: 7,
    });
  });

  it('întoarce redirect cu headere mutabile după salvarea unei sesiuni', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'slot-id', error: null });
    const url = new URL('http://localhost:8787/api/spovedanie/gestionare');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        actiune: 'interval',
        preot: 'alexandru_gherasim',
        de_la: '2026-11-30',
        incepe: '2026-12-01T08:00',
        se_incheie: '2026-12-01T08:30',
        locuri: '2',
        minute_loc: '15',
      }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toBe(
      'http://localhost:8787/spovedanie/gestionare?preot=alexandru_gherasim&de_la=2026-11-30&stare=salvat',
    );
    expect(() => response?.headers.set('X-Frame-Options', 'DENY')).not.toThrow();
    expect(rpc).toHaveBeenCalledWith('create_confession_slot', expect.objectContaining({
      p_priest_key: 'alexandru_gherasim',
      p_seat_count: 2,
      p_minutes_per_seat: 15,
    }));
  });

  it('actualizează minutele per loc și capacitatea pe sesiunea selectată', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const url = new URL('http://localhost:8787/api/spovedanie/gestionare');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        actiune: 'setari-sesiune',
        preot: 'alexandru_gherasim',
        de_la: '2026-11-30',
        interval: '11111111-1111-4111-8111-111111111111',
        locuri: '6',
        minute_loc: '10',
      }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(rpc).toHaveBeenCalledWith('update_confession_slot_settings', {
      p_slot: '11111111-1111-4111-8111-111111111111',
      p_seat_count: 6,
      p_minutes_per_seat: 10,
    });
  });

  it('refuză crearea când locurile și minutele depășesc intervalul ales', async () => {
    const rpc = vi.fn();
    const url = new URL('http://localhost:8787/api/spovedanie/gestionare');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        actiune: 'interval',
        preot: 'alexandru_gherasim',
        de_la: '2026-11-30',
        incepe: '2026-12-01T08:00',
        se_incheie: '2026-12-01T09:00',
        locuri: '8',
        minute_loc: '10',
      }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toContain('stare=invalid');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('explică intervalul minim dintre programări', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '23514' } });
    const url = new URL('http://localhost:8787/api/spovedanie/rezervare');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        actiune: 'rezervare',
        interval: '11111111-1111-4111-8111-111111111111',
        loc: '1',
        preot: 'alexandru_gherasim',
        de_la: '2026-11-30',
      }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await reserve?.(context);

    expect(response?.status).toBe(409);
    expect(await response?.json()).toEqual({
      error: 'Rezervarea trebuie făcută la duhovnicul ales și trebuie să respecte intervalul minim.',
    });
  });
});