import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { POST } from '../src/pages/api/spovedanie/gestionare';
import { POST as reserve } from '../src/pages/api/spovedanie/rezervare';
import { POST as session } from '../src/pages/api/spovedanie/sesiune';

const SLOT = '11111111-1111-4111-8111-111111111111';

function sessionContext(fields: Record<string, string>, accept: string, locals: Record<string, unknown>) {
  const url = new URL('http://localhost:8787/api/spovedanie/sesiune');
  const request = new Request(url, {
    method: 'POST',
    headers: { Origin: url.origin, Accept: accept, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ preot: 'alexandru_gherasim', interval: SLOT, loc: '2', ...fields }),
  });
  return { request, url, locals } as unknown as Parameters<NonNullable<APIRoute>>[0];
}

describe('endpoint sesiune spovedanie', () => {
  it('consemnează prezența și răspunde JSON', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const response = await session?.(sessionContext({ actiune: 'absent' }, 'application/json', { supabase: { rpc } }));

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith('mark_confession_attendance', { p_slot: SLOT, p_seat: 2, p_status: 'absent' });
  });

  it('trimite chemarea preotului și anunțurile enoriașului', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const booking = '22222222-2222-4222-8222-222222222222';

    await session?.(sessionContext({ actiune: 'cheama' }, 'application/json', { supabase: { rpc } }));
    expect(rpc).toHaveBeenLastCalledWith('call_confession_attendee', { p_slot: SLOT, p_seat: 2 });

    const late = await session?.(sessionContext(
      { actiune: 'anunta', programare: booking, tip: 'intarziere', minute: '15', interval: '', loc: '' }, 'text/html', { supabase: { rpc } },
    ));
    expect(late?.headers.get('Location')).toBe('http://localhost:8787/spovedanie/live?preot=alexandru_gherasim&stare=anuntat#programarea-mea');
    expect(rpc).toHaveBeenLastCalledWith('send_confession_notice', { p_booking: booking, p_kind: 'intarziere', p_delay: 15 });

    await session?.(sessionContext({ actiune: 'anunta', programare: booking, tip: 'sosire', minute: '15' }, 'application/json', { supabase: { rpc } }));
    expect(rpc).toHaveBeenLastCalledWith('send_confession_notice', { p_booking: booking, p_kind: 'sosire', p_delay: null });

    rpc.mockClear();
    const badDelay = await session?.(sessionContext({ actiune: 'anunta', programare: booking, tip: 'intarziere', minute: '7' }, 'application/json', { supabase: { rpc } }));
    expect(badDelay?.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('alege enoriașul din listă după ID și criptează numele extern', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const seal = vi.fn().mockResolvedValue('pd1.aXY.Y2lwaGVy');
    const locals = { supabase: { rpc }, personalData: { seal } };

    const fromList = await session?.(sessionContext({ actiune: 'inlocuire', inlocuitor: 'Enoriaș Fictiv · ID 42' }, 'text/html', locals));
    expect(fromList?.status).toBe(303);
    expect(fromList?.headers.get('Location')).toBe(
      `http://localhost:8787/spovedanie/live?preot=alexandru_gherasim&stare=salvat#loc-${SLOT}-2`,
    );
    expect(rpc).toHaveBeenLastCalledWith('replace_confession_attendee', { p_slot: SLOT, p_seat: 2, p_account: 42, p_name: null });

    await session?.(sessionContext({ actiune: 'inlocuire', inlocuitor: '  Vizitator   Extern ' }, 'text/html', locals));
    expect(seal).toHaveBeenCalledWith('display_name', 'Vizitator Extern');
    expect(rpc).toHaveBeenLastCalledWith('replace_confession_attendee', {
      p_slot: SLOT, p_seat: 2, p_account: null, p_name: 'pd1.aXY.Y2lwaGVy',
    });
  });

  it('refuză acțiunile necunoscute și numele invalide fără a apela baza de date', async () => {
    const rpc = vi.fn();
    const unknown = await session?.(sessionContext({ actiune: 'toString' }, 'application/json', { supabase: { rpc } }));
    const invalidName = await session?.(sessionContext({ actiune: 'inlocuire', inlocuitor: '12' }, 'application/json', { supabase: { rpc } }));

    expect(unknown?.status).toBe(400);
    expect(invalidName?.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('endpoint gestionare spovedanie', () => {
  function managementContext(fields: Record<string, string>, accept: string, locals: Record<string, unknown>) {
    const url = new URL('http://localhost:8787/api/spovedanie/gestionare');
    const request = new Request(url, {
      method: 'POST',
      headers: { Origin: url.origin, Accept: accept, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ preot: 'alexandru_gherasim', de_la: '2026-11-30', ...fields }),
    });
    return { request, url, locals } as unknown as Parameters<NonNullable<APIRoute>>[0];
  }

  it('acceptă cheia unui calendar nou și lasă autorizarea bazei de date', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const key = 'calendar_1234567890abcdef1234567890abcdef';
    const response = await POST?.(managementContext({ preot: key, actiune: 'editare-start' }, 'text/html', { supabase: { rpc } }));
    expect(response?.status).toBe(303);
    expect(rpc).toHaveBeenCalledWith('start_confession_edit', { p_priest_key: key });
  });

  it('trimite ștergerea istoricului către RPC-ul rezervat developerului', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const response = await POST?.(managementContext({ actiune: 'sterge-sesiune-istoric', interval: SLOT }, 'text/html', { supabase: { rpc } }));
    expect(response?.headers.get('Location')).toContain('stare=istoric-sters');
    expect(rpc).toHaveBeenCalledWith('developer_delete_past_confession_slot', { p_slot: SLOT });
  });

  it('salvează condițiile de eligibilitate (intervalul minim poate fi dezactivat)', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const response = await POST?.(managementContext({ actiune: 'eligibilitate', zile_minime: '7' }, 'text/html', { supabase: { rpc } }));

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toContain('stare=eligibilitate-salvata');
    expect(rpc).toHaveBeenCalledWith('update_confession_priest_eligibility', {
      p_priest_key: 'alexandru_gherasim',
      p_enabled: false,
      p_minimum_days: 7,
    });
  });

  it('cere editarea activă și păstrează orele grilei după redirect', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '55000' } });
    const response = await POST?.(managementContext(
      { actiune: 'sterge', interval: SLOT, ora_de_la: '6', ora_pana: '26', luna: '2026-12' },
      'text/html',
      { supabase: { rpc } },
    ));

    expect(response?.headers.get('Location')).toBe(
      'http://localhost:8787/spovedanie/gestionare?preot=alexandru_gherasim&de_la=2026-11-30&ora_de_la=6&ora_pana=26&luna=2026-12&stare=editare-inchisa',
    );
  });

  it('pune un enoriaș pe loc după ID-ul din listă și refuză textul liber', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'booking', error: null });
    await POST?.(managementContext({ actiune: 'programeaza', interval: SLOT, loc: '3', enorias: 'Enoriaș Fictiv · ID 42' }, 'text/html', { supabase: { rpc } }));
    expect(rpc).toHaveBeenCalledWith('assign_confession_seat', { p_slot: SLOT, p_seat: 3, p_account: 42 });

    rpc.mockClear();
    const invalid = await POST?.(managementContext({ actiune: 'programeaza', interval: SLOT, loc: '3', enorias: 'Enoriaș Fictiv' }, 'text/html', { supabase: { rpc } }));
    expect(invalid?.headers.get('Location')).toContain('stare=enorias-invalid');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('confirmă editarea și pregătește notificarea de locuri noi doar la cerere', async () => {
    const rpc = vi.fn(async (name: string) => (name === 'confirm_confession_edit'
      ? { data: [{ published_sessions: 2, notified_profiles: 1 }], error: null }
      : { data: 3, error: null }));
    const response = await POST?.(managementContext({ actiune: 'editare-confirma', notifica_locuri: '1' }, 'text/html', { supabase: { rpc } }));

    expect(response?.headers.get('Location')).toContain('stare=confirmat');
    expect(rpc).toHaveBeenCalledWith('start_confession_places_announcement', { p_priest_key: 'alexandru_gherasim' });

    rpc.mockClear();
    await POST?.(managementContext({ actiune: 'editare-confirma', notifica_locuri: '0' }, 'text/html', { supabase: { rpc } }));
    expect(rpc).not.toHaveBeenCalledWith('start_confession_places_announcement', expect.anything());
  });

  it('trimite un lot de notificări fără date despre programare în e-mail', async () => {
    const rpc = vi.fn(async (name: string) => (name === 'claim_confession_notifications'
      ? {
        data: [
          { notification_kind: 'modificare', was_cancelled: true, was_added: true, was_moved: false, recipient_email: 'pd1.sealed' },
          { notification_kind: 'locuri_noi', was_cancelled: false, was_added: false, was_moved: false, recipient_email: null },
        ],
        error: null,
      }
      : { data: [{ queued_notifications: 0 }], error: null }));
    const send = vi.fn().mockResolvedValue(undefined);
    const locals = {
      supabase: { rpc },
      email: { isConfigured: vi.fn().mockResolvedValue(true), send },
      personalData: { open: vi.fn().mockResolvedValue('enorias@example.org') },
    };

    const response = await POST?.(managementContext({ actiune: 'trimite-notificari' }, 'application/json', locals));

    expect(await response?.json()).toEqual({ ok: true, sent: 1, failed: 0, skipped: 1, remaining: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0][0] as { to: string; text: string; subject: string };
    expect(message.to).toBe('enorias@example.org');
    expect(message.text).toContain('anulată');
    expect(message.text).toContain('interval nou');
    expect(message.text).not.toMatch(/\d{2}:\d{2}/);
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

describe('endpoint rezervare: membri, titular și acțiunile preotului', () => {
  const MEMBER = '33333333-3333-4333-8333-333333333333';
  const BOOKING = '22222222-2222-4222-8222-222222222222';

  function reserveContext(fields: Record<string, string>, locals: Record<string, unknown>) {
    const url = new URL('http://localhost:8787/api/spovedanie/rezervare');
    const request = new Request(url, {
      method: 'POST',
      headers: { Origin: url.origin, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ preot: 'alexandru_gherasim', de_la: '2026-11-30', ...fields }),
    });
    return { request, url, locals } as unknown as Parameters<NonNullable<APIRoute>>[0];
  }

  it('rezervă în nume personal implicit sau pentru membrul ales', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'booking', error: null });
    await reserve?.(reserveContext({ actiune: 'rezervare', interval: SLOT, loc: '2', membru: '' }, { supabase: { rpc } }));
    expect(rpc).toHaveBeenLastCalledWith('book_confession_seat', { p_slot: SLOT, p_seat_number: 2 });
    await reserve?.(reserveContext({ actiune: 'rezervare', interval: SLOT, loc: '2', membru: MEMBER }, { supabase: { rpc } }));
    expect(rpc).toHaveBeenLastCalledWith('book_confession_seat_for', { p_profile: MEMBER, p_slot: SLOT, p_seat: 2 });
  });

  it('schimbă titularul pe sine sau pe un membru și refuză valori arbitrare', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'booking', error: null });
    const personal = await reserve?.(reserveContext({ actiune: 'schimba-titular', programare: BOOKING, titular: 'personal' }, { supabase: { rpc } }));
    expect(await personal?.json()).toEqual({ ok: true, message: 'Titularul locului a fost schimbat.' });
    expect(rpc).toHaveBeenLastCalledWith('change_confession_booking_holder', { p_booking: BOOKING, p_profile: null });

    rpc.mockClear();
    const invalid = await reserve?.(reserveContext({ actiune: 'schimba-titular', programare: BOOKING, titular: 'altcineva' }, { supabase: { rpc } }));
    expect(invalid?.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('preotul programează direct și enoriașii afectați sunt notificați imediat', async () => {
    const rpc = vi.fn(async (name: string) => {
      if (name === 'manager_assign_confession_seat_now') return { data: true, error: null };
      if (name === 'claim_confession_notifications') return { data: [], error: null };
      return { data: [{ queued_notifications: 0 }], error: null };
    });
    const locals = {
      supabase: { rpc },
      email: { isConfigured: vi.fn().mockResolvedValue(true), send: vi.fn() },
      personalData: { open: vi.fn() },
    };
    const response = await reserve?.(reserveContext({ actiune: 'preot-programeaza', interval: SLOT, loc: '1', enorias: '42' }, locals));

    expect(await response?.json()).toEqual({ ok: true, message: 'Programarea a fost salvată. Enoriașii afectați au fost notificați.' });
    expect(rpc).toHaveBeenCalledWith('manager_assign_confession_seat_now', { p_slot: SLOT, p_seat: 1, p_account: 42 });
    expect(rpc).toHaveBeenCalledWith('claim_confession_notifications', { p_priest_key: 'alexandru_gherasim', p_limit: 20 });
  });

  it('în timpul editării deschise, anularea preotului așteaptă confirmarea', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const response = await reserve?.(reserveContext({ actiune: 'preot-anuleaza', programare: BOOKING }, { supabase: { rpc } }));

    expect(await response?.json()).toEqual({ ok: true, message: 'Programarea a fost anulată. Enoriașii vor fi notificați la confirmarea editării în curs.' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});