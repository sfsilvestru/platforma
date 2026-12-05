import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { ageLabel, meetingDay, meetingTime, parseMeetingInput, parseProgramInput } from '../src/lib/catechesis';
import { isAdminImplicit, getFunction } from '../src/lib/permissions/catalog';
import { POST as enroll } from '../src/pages/api/cateheza-copii/index';
import { POST as manage } from '../src/pages/api/cateheza-copii/gestionare';

describe('cateheza copii: validări', () => {
  const program = { title: '  Grupa   mică ', coordinator: 'Coordonator Fictiv', ageMin: '6', ageMax: 9, description: ' Text ', enrollmentOpen: true };

  it('acceptă un program valid și normalizează textul', () => {
    expect(parseProgramInput(program)).toEqual({
      ok: true,
      value: { title: 'Grupa mică', coordinator: 'Coordonator Fictiv', ageMin: 6, ageMax: 9, description: 'Text', enrollmentOpen: true },
    });
    expect(parseProgramInput({ ...program, enrollmentOpen: 'da' })).toMatchObject({ ok: true, value: { enrollmentOpen: false } });
  });

  it('respinge titlul, coordonatorul sau vârstele invalide', () => {
    expect(parseProgramInput({ ...program, title: 'A' }).ok).toBe(false);
    expect(parseProgramInput({ ...program, coordinator: '' }).ok).toBe(false);
    expect(parseProgramInput({ ...program, ageMin: 10, ageMax: 9 }).ok).toBe(false);
    expect(parseProgramInput({ ...program, ageMax: 19 }).ok).toBe(false);
    expect(parseProgramInput({ ...program, ageMin: '-1' }).ok).toBe(false);
    expect(parseProgramInput({ ...program, description: 'x'.repeat(2001) }).ok).toBe(false);
  });

  it('întâlnirea are data și orele valide, în aceeași zi', () => {
    expect(parseMeetingInput({ date: '2026-12-12', start: '10:00', end: '11:30', location: ' Sala ', topic: '' })).toEqual({
      ok: true,
      value: { startsAt: '2026-12-12T10:00:00', endsAt: '2026-12-12T11:30:00', location: 'Sala', topic: '' },
    });
    expect(parseMeetingInput({ date: '2026-02-30', start: '10:00', end: '11:00' }).ok).toBe(false);
    expect(parseMeetingInput({ date: '2026-12-12', start: '11:00', end: '10:00' }).ok).toBe(false);
    expect(parseMeetingInput({ date: '2026-12-12', start: '24:00', end: '10:00' }).ok).toBe(false);
  });

  it('formatează ziua, ora și vârsta', () => {
    expect(meetingDay('2026-12-05T13:15:00')).toBe('Sâmbătă, 5 decembrie');
    expect(meetingTime('2026-12-05T13:15:00', '2026-12-05T13:30:00')).toBe('13:15–13:30');
    expect(ageLabel(6, 9)).toBe('6–9 ani');
    expect(ageLabel(7, 7)).toBe('7 ani');
  });
});

describe('cateheza copii: privilegiul de gestionare', () => {
  it('nu este implicit pentru administratori', () => {
    const fn = getFunction('cateheza_copii.gestionare');
    expect(fn && isAdminImplicit(fn)).toBe(false);
    const other = getFunction('abonamente.gestionare');
    expect(other && isAdminImplicit(other)).toBe(true);
  });
});

function jsonContext(path: string, body: unknown, locals: Record<string, unknown>) {
  const url = new URL(`http://localhost:8787${path}`);
  const req = new Request(url, {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { request: req, url, locals } as unknown as Parameters<NonNullable<APIRoute>>[0];
}

const PROGRAM = '11111111-1111-4111-8111-111111111111';
const PROFILE = '22222222-2222-4222-8222-222222222222';

describe('cateheza copii: endpointuri', () => {
  it('criptează coordonatorul înainte de salvare', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: PROGRAM, error: null });
    const seal = vi.fn().mockResolvedValue('pd1.aXY.Y2lwaGVy');
    const response = await manage?.(jsonContext('/api/cateheza-copii/gestionare', {
      action: 'program', title: 'Grupa mică', coordinator: 'Coordonator Fictiv', ageMin: 6, ageMax: 9, description: '', enrollmentOpen: true,
    }, { supabase: { rpc }, personalData: { seal } }));
    expect(response?.status).toBe(200);
    expect(seal).toHaveBeenCalledWith('catechesis_coordinator', 'Coordonator Fictiv');
    expect(rpc).toHaveBeenCalledWith('save_catechesis_program', expect.objectContaining({ p_program: null, p_coordinator: 'pd1.aXY.Y2lwaGVy' }));
  });

  it('trimite notificările push după publicare', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ published: 2, recipients: 3 }], error: null });
    const deliverPending = vi.fn().mockResolvedValue({ sent: 3, failed: 0, expired: 0 });
    const response = await manage?.(jsonContext('/api/cateheza-copii/gestionare', { action: 'publica', programId: PROGRAM }, {
      supabase: { rpc }, push: { deliverPending },
    }));
    expect(await response?.json()).toEqual({ ok: true, published: 2, recipients: 3 });
    expect(deliverPending).toHaveBeenCalledOnce();
  });

  it('înscrierea traduce erorile de program închis și dublură', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '23514' } });
    const body = { action: 'inscriere', programId: PROGRAM, profileId: PROFILE, groupId: null };
    const closed = await enroll?.(jsonContext('/api/cateheza-copii', body, { supabase: { rpc } }));
    expect(closed?.status).toBe(409);
    expect(await closed?.json()).toEqual({ error: 'Nu se mai fac înscrieri la acest program.' });
    expect(rpc).toHaveBeenCalledWith('enroll_catechesis', { p_program: PROGRAM, p_profile: PROFILE, p_group: null });
    const invalid = await enroll?.(jsonContext('/api/cateheza-copii', { ...body, groupId: 'x' }, { supabase: { rpc } }));
    expect(invalid?.status).toBe(400);
  });
});
