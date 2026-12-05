import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { GET, POST } from '../src/pages/api/spovedanie/live';

describe('endpoint live spovedanie', () => {
  it('returnează doar intervale agregate, rezervarea proprie și contorul agregat', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: [
        {
          item_type: 'slot', item_id: 'slot-a', starts_at: '2026-12-01 08:00:00', ends_at: '2026-12-01 09:00:00',
          label: null, seat_count: 3, minutes_per_seat: 20, seat_number: 1, occupied: true, booking_id: 'booking-own', booked_by: 'Enoriaș Fictiv', holder_profile_id: 'profil-propriu',
        },
        {
          item_type: 'slot', item_id: 'slot-a', starts_at: '2026-12-01 08:00:00', ends_at: '2026-12-01 09:00:00',
          label: null, seat_count: 3, minutes_per_seat: 20, seat_number: 2, occupied: false, booking_id: null, booked_by: null,
        },
        {
          item_type: 'slot', item_id: 'slot-a', starts_at: '2026-12-01 08:00:00', ends_at: '2026-12-01 09:00:00',
          label: null, seat_count: 3, minutes_per_seat: 20, seat_number: 3, occupied: true, booking_id: null, booked_by: null,
        },
        {
          item_type: 'block', item_id: 'block-a', starts_at: '2026-12-01 10:00:00', ends_at: '2026-12-01 11:00:00',
          label: 'Slujbă de probă', seat_count: null, minutes_per_seat: null, seat_number: null, occupied: null, booking_id: null, booked_by: null,
        },
      ], error: null })
      .mockResolvedValueOnce({ data: 4, error: null })
      .mockResolvedValueOnce({ data: [{ priest_key: 'alexandru_gherasim', can_manage: false }], error: null })
      .mockResolvedValueOnce({ data: [{ blocked_day: '2026-12-03' }], error: null });
    const url = new URL('http://localhost:8787/api/spovedanie/live?preot=alexandru_gherasim&de_la=2026-11-30&pana=2026-12-06');
    const context = { url, locals: { supabase: { rpc }, profile: { id: 'profil-propriu' }, personalData: null } } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await GET?.(context);
    const body = await response?.json();

    expect(response?.status).toBe(200);
    expect(body).toEqual({
      slots: [
        { id: 'slot-a:1', sessionId: 'slot-a', seatNumber: 1, startsAt: '2026-12-01 08:00:00', endsAt: '2026-12-01 08:20:00', occupied: true, myBookingId: 'booking-own', holder: 'personal', bookedBy: 'Enoriaș Fictiv' },
        { id: 'slot-a:2', sessionId: 'slot-a', seatNumber: 2, startsAt: '2026-12-01 08:20:00', endsAt: '2026-12-01 08:40:00', occupied: false, myBookingId: null },
        { id: 'slot-a:3', sessionId: 'slot-a', seatNumber: 3, startsAt: '2026-12-01 08:40:00', endsAt: '2026-12-01 09:00:00', occupied: true, myBookingId: null },
      ],
      blocks: [{ id: 'block-a', startsAt: '2026-12-01 10:00:00', endsAt: '2026-12-01 11:00:00', label: 'Slujbă de probă' }],
      activeParishioners: 4,
      restrictedDays: ['2026-12-03'],
    });
    expect(JSON.stringify(body)).not.toContain('seat_number');
    expect(JSON.stringify(body)).not.toContain('booked_by');
  });

  it('heartbeat-ul cere aceeași origine și întoarce doar numărul agregat', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const url = new URL('http://localhost:8787/api/spovedanie/live');
    const request = new Request(url, {
      method: 'POST',
      headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ priest: 'alexandru_gherasim' }),
    });
    const context = { request, url, locals: { supabase: { rpc } } } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ activeParishioners: 2 });
    expect(rpc).toHaveBeenCalledWith('heartbeat_confession_presence', { p_priest_key: 'alexandru_gherasim' });
  });

  it('respinge heartbeat-ul cross-origin', async () => {
    const rpc = vi.fn();
    const url = new URL('http://localhost:8787/api/spovedanie/live');
    const request = new Request(url, {
      method: 'POST',
      headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ priest: 'alexandru_gherasim' }),
    });
    const context = { request, url, locals: { supabase: { rpc } } } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});