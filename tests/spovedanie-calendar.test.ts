import { describe, expect, it } from 'vitest';
import { buildDayGrid, buildEvents, monthView, placeEvents, type CalendarRow } from '../src/lib/confession/calendar';

function seatRow(id: string, startsAt: string, endsAt: string, seat: number, bookedBy: string | null = null): CalendarRow {
  return {
    item_type: 'slot', item_id: id, starts_at: startsAt, ends_at: endsAt, label: null, seat_count: 2,
    minutes_per_seat: 30, seat_number: seat, occupied: bookedBy !== null, booking_id: bookedBy ? `b-${seat}` : null,
    booked_by: bookedBy, published: true,
  };
}

const WEEK = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17'];

describe('calendarul de gestionare a spovedaniei', () => {
  it('grupează locurile pe sesiuni, cu ora și numele fiecărui loc', () => {
    const [session] = buildEvents([
      seatRow('s1', '2027-01-12 10:00:00', '2027-01-12 11:00:00', 2, 'Enoriaș Fictiv'),
      seatRow('s1', '2027-01-12 10:00:00', '2027-01-12 11:00:00', 1),
    ]);
    expect(session).toMatchObject({ type: 'slot', bookedCount: 1 });
    expect(session.type === 'slot' && session.seats.map((seat) => [seat.startsAt.slice(11, 16), seat.name])).toEqual([
      ['10:00', null],
      ['10:30', 'Enoriaș Fictiv'],
    ]);
  });

  it('păstrează implicit 07:00–23:00 și extinde ziua după miezul nopții', () => {
    const empty = placeEvents([], WEEK, 7, 23);
    expect([empty.gridStart, empty.gridEnd]).toEqual([7 * 60, 23 * 60]);

    const events = buildEvents([
      seatRow('late', '2027-01-12 23:00:00', '2027-01-13 01:00:00', 1),
      seatRow('night', '2027-01-15 00:30:00', '2027-01-15 01:30:00', 1),
    ]);
    const { placed, gridStart, gridEnd } = placeEvents(events, WEEK, 7, 23);
    expect(placed.map((item) => [item.event.id, item.day, item.start, item.end])).toEqual([
      ['late', '2027-01-12', 23 * 60, 25 * 60],
      ['night', '2027-01-14', 24 * 60 + 30, 25 * 60 + 30],
    ]);
    expect([gridStart, gridEnd]).toEqual([7 * 60, 26 * 60]);

    const grid = buildDayGrid(placed, '2027-01-12', gridStart, gridEnd);
    expect(grid[(23 * 60 - gridStart) / 5]).toMatchObject({ kind: 'event', rowSpan: 24 });
  });

  it('construiește luna pe săptămâni complete, cu zilele care au sesiuni', () => {
    const month = monthView('2027-02', new Map([['2027-02-10', { sessions: 2, unpublished: 1 }]]));
    expect(month.weeks[0].start).toBe('2027-02-01');
    expect(month.weeks.at(-1)?.days.at(-1)?.date).toBe('2027-02-28');
    expect(month.weeks.flatMap((week) => week.days).find((day) => day.date === '2027-02-10')).toMatchObject({ sessions: 2, unpublished: 1 });
  });
});
