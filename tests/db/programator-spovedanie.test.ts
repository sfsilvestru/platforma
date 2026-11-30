import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser } from './harness';

let db: PGlite;
let developer: string;
let priest: string;
let delegate: string;
let parishioner: string;

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator Test');
  priest = await createUser(db, 'Pr. Alexandru Gherasim');
  delegate = await createUser(db, 'Ajutor Test');
  parishioner = await createUser(db, 'Enoriaș Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query("update public.profiles set role = 'preot' where id = $1", [priest]);
  await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
});

async function as<T extends Record<string, unknown> = Record<string, unknown>>(
  actor: string,
  sql: string,
  params: unknown[] = [],
) {
  return asUser(db, actor, (tx) => tx.query<T>(sql, params));
}

async function createSlot(actor = priest) {
  const { rows } = await as<{ id: string }>(actor,
    'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, $4) as id',
    ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 10:30:00', 2],
  );
  return rows[0].id as string;
}

describe('programator spovedanie', () => {
  it('afișează cele trei opțiuni, iar preotul își poate administra doar programul', async () => {
    const { rows } = await as<{ priest_key: string; can_manage: boolean }>(priest, 'select * from public.confession_priest_options()');
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.priest_key === 'alexandru_gherasim')?.can_manage).toBe(true);
    expect(rows.find((row) => row.priest_key === 'adrian_argintariu')?.can_manage).toBe(false);
  });

  it('returnează zilele restricționate pentru preotul asignat', async () => {
    const { rows } = await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1) as id',
      ['adrian_argintariu', '2027-05-10 10:00:00', '2027-05-10 10:30:00'],
    );
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [rows[0].id]);

    const restricted = await as<{ blocked_day: string }>(parishioner,
      'select blocked_day::text as blocked_day from public.confession_restricted_booking_days($1::date, $2::date)',
      ['2027-05-05', '2027-05-15'],
    );
    const unrestrictedForPriest = await as<{ blocked_day: string }>(priest,
      'select blocked_day::text as blocked_day from public.confession_restricted_booking_days($1::date, $2::date)',
      ['2027-05-05', '2027-05-15'],
    );

    expect(restricted.rows.map((row) => row.blocked_day)).toEqual([
      '2027-05-06', '2027-05-07', '2027-05-08', '2027-05-09', '2027-05-10',
      '2027-05-11', '2027-05-12', '2027-05-13', '2027-05-14',
    ]);
    expect(unrestrictedForPriest.rows).toEqual([]);
  });

  it('asignează duhovnicul la prima rezervare și refuză rezervări la alt preot', async () => {
    const firstSlot = await createSlot();
    const otherSlot = await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2) as id',
      ['adrian_argintariu', '2027-01-20 10:00:00', '2027-01-20 10:30:00'],
    );
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [firstSlot]);

    const assignment = await as<{ assigned_priest_key: string; minimum_booking_interval_days: number }>(
      parishioner,
      'select assigned_priest_key, minimum_booking_interval_days from public.confession_my_assignment()',
    );
    expect(assignment.rows[0]).toMatchObject({
      assigned_priest_key: 'alexandru_gherasim',
      minimum_booking_interval_days: 5,
    });
    await expect(as(parishioner, 'select public.book_confession_seat($1, 1)', [otherSlot.rows[0].id]))
      .rejects.toThrow(/duhovnicul ales în profil/);
  });

  it('schimbarea duhovnicului anulează programările viitoare la ceilalți preoți', async () => {
    const firstSlot = await createSlot();
    const otherSlot = await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2) as id',
      ['adrian_argintariu', '2027-01-20 10:00:00', '2027-01-20 10:30:00'],
    );
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [firstSlot]);
    await as(parishioner, 'select public.set_confession_priest($1)', ['adrian_argintariu']);

    const bookings = await db.query<{ count: number }>(
      'select count(*)::integer as count from public.confession_bookings where profile_id = $1',
      [parishioner],
    );
    const assignment = await as<{ assigned_priest_key: string }>(
      parishioner,
      'select assigned_priest_key from public.confession_my_assignment()',
    );

    expect(bookings.rows[0].count).toBe(0);
    expect(assignment.rows[0].assigned_priest_key).toBe('adrian_argintariu');
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [otherSlot.rows[0].id]);
  });

  it('titularul poate configura intervalul său minim, iar regula se aplică la rezervare', async () => {
    await as(priest, 'select public.update_confession_priest_booking_policy($1, $2)', ['alexandru_gherasim', 2]);
    const policy = await as<{ confession_priest_booking_policy: number }>(
      priest,
      'select public.confession_priest_booking_policy($1)',
      ['alexandru_gherasim'],
    );
    const firstSlot = await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1) as id',
      ['alexandru_gherasim', '2027-02-10 08:00:00', '2027-02-10 08:15:00'],
    );
    const secondSlot = await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1) as id',
      ['alexandru_gherasim', '2027-02-12 08:00:00', '2027-02-12 08:15:00'],
    );
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [firstSlot.rows[0].id]);
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [secondSlot.rows[0].id]);

    expect(policy.rows[0].confession_priest_booking_policy).toBe(2);
    await expect(as(priest,
      'select public.update_confession_priest_booking_policy($1, $2)', ['adrian_argintariu', 2],
    )).rejects.toThrow(/Neautorizat/);
  });

  it('delegarea acordă acces numai la programul preotului care a delegat', async () => {
    await as(priest, 'select public.set_confession_delegate($1, $2, true)', ['alexandru_gherasim', delegate]);
    const { rows } = await as<{ priest_key: string; can_manage: boolean }>(delegate, 'select * from public.confession_priest_options()');
    expect(rows.find((row) => row.priest_key === 'alexandru_gherasim')?.can_manage).toBe(true);
    expect(rows.find((row) => row.priest_key === 'adrian_argintariu')?.can_manage).toBe(false);
    await as(delegate,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1)',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 10:30:00'],
    );
    await expect(as(delegate, 'select * from public.confession_delegates_list($1)', ['alexandru_gherasim']))
      .rejects.toThrow(/Neautorizat/);
    await expect(as(parishioner,
      'select public.set_confession_delegate($1, $2, true)', ['alexandru_gherasim', delegate],
    )).rejects.toThrow(/Neautorizat/);
  });

  it('rezervările ascund identitatea altor enoriași și nu permit locuri duplicate', async () => {
    const slot = await createSlot();
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [slot]);

    const calendar = await as<{ seat_number: number; occupied: boolean; booked_by: string | null; booking_id: string | null }>(delegate, 'select * from public.confession_calendar($1, $2, $3)', [
      'alexandru_gherasim', '2027-01-15', '2027-01-15',
    ]);
    expect(calendar.rows.find((row) => row.seat_number === 1)).toMatchObject({ occupied: true, booked_by: null, booking_id: null });
    await expect(as(priest, 'select public.book_confession_seat($1, 1)', [slot])).rejects.toThrow();

    const managerCalendar = await as<{ seat_number: number; booked_by: string | null }>(priest, 'select * from public.confession_calendar($1, $2, $3)', [
      'alexandru_gherasim', '2027-01-15', '2027-01-15',
    ]);
    expect(managerCalendar.rows.find((row) => row.seat_number === 1)?.booked_by).toBe('Enoriaș Test');
  });

  it('refuză intervalele de programare care se suprapun cu blocaje sau cu alte intervale', async () => {
    await as(priest,
      'select public.create_confession_block($1, $2::timestamp, $3::timestamp, $4)',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 11:00:00', 'Sfânta Liturghie'],
    );
    await expect(createSlot()).rejects.toThrow(/suprapune/);

    await as(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2)',
      ['alexandru_gherasim', '2027-01-15 11:00:00', '2027-01-15 11:30:00'],
    );
    await expect(as(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2)',
      ['alexandru_gherasim', '2027-01-15 11:15:00', '2027-01-15 11:45:00'],
    )).rejects.toThrow(/suprapune/);
  });

  it('doar developerul poate delega fără a fi preotul programului', async () => {
    await as(developer, 'select public.set_confession_delegate($1, $2, true)', ['adrian_argintariu', delegate]);
    const { rows } = await as<{ priest_key: string; can_manage: boolean }>(delegate, 'select * from public.confession_priest_options()');
    expect(rows.find((row) => row.priest_key === 'adrian_argintariu')?.can_manage).toBe(true);
    await expect(as(parishioner, 'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1)', [
      'adrian_argintariu', '2027-01-15 10:00:00', '2027-01-15 10:30:00',
    ])).rejects.toThrow(/Neautorizat/);
  });

  it('preotul poate corecta un blocaj, iar delegatul nu îl poate șterge', async () => {
    const { rows } = await as<{ block_id: string }>(priest,
      'select public.create_confession_block($1, $2::timestamp, $3::timestamp, $4) as block_id',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 11:00:00', 'Slujbă de probă'],
    );
    await expect(as(delegate, 'select public.delete_confession_block($1)', [rows[0].block_id]))
      .rejects.toThrow(/Neautorizat/);
    await as(priest, 'select public.delete_confession_block($1)', [rows[0].block_id]);
    await as(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1)',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 10:30:00'],
    );
  });

  it('generează recurent sesiunile selectate și anulează întregul lot la suprapunere', async () => {
    const { rows } = await as<{ created: number }>(priest,
      'select public.create_confession_schedule($1, $2::date, $3::date, $4::integer[], $5::time, $6::time, $7) as created',
      ['alexandru_gherasim', '2027-01-18', '2027-01-27', [1, 3], '08:30', '10:00', 8],
    );
    expect(rows[0].created).toBe(4);

    await as(priest,
      'select public.create_confession_block($1, $2::timestamp, $3::timestamp, $4)',
      ['alexandru_gherasim', '2027-02-03 08:00:00', '2027-02-03 10:30:00', 'Slujbă de probă'],
    );
    await expect(as(priest,
      'select public.create_confession_schedule($1, $2::date, $3::date, $4::integer[], $5::time, $6::time, $7)',
      ['alexandru_gherasim', '2027-02-02', '2027-02-04', [1, 2, 3, 4], '08:30', '10:00', 8],
    )).rejects.toThrow(/suprapune/);
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.confession_slots where priest_key = 'alexandru_gherasim' and starts_at::date between '2027-02-02' and '2027-02-04'",
    );
    expect(count.rows[0].count).toBe(0);
  });

  it('păstrează locurile și minutele per sesiune în limitele duratei și rezervărilor', async () => {
    const { rows } = await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, $4, $5) as id',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 11:00:00', 4, 15],
    );
    const slot = rows[0].id;

    await as(priest, 'select public.update_confession_slot_settings($1, $2, $3)', [slot, 6, 10]);
    const calendar = await as<{ seat_count: number; minutes_per_seat: number }>(
      priest,
      'select distinct seat_count, minutes_per_seat from public.confession_calendar($1, $2, $3)',
      ['alexandru_gherasim', '2027-01-15', '2027-01-15'],
    );
    expect(calendar.rows).toEqual([{ seat_count: 6, minutes_per_seat: 10 }]);
    await expect(as(priest, 'select public.update_confession_slot_settings($1, $2, $3)', [slot, 7, 10]))
      .rejects.toThrow(/depășesc durata/);

    await as(parishioner, 'select public.book_confession_seat($1, 6)', [slot]);
    await expect(as(priest, 'select public.update_confession_slot_settings($1, $2, $3)', [slot, 5, 10]))
      .rejects.toThrow(/locurile deja rezervate/);
  });

  it('alocă automat locuri consecutive fără dublă rezervare și refuză sesiunea plină', async () => {
    const slot = await createSlot();
    const first = await as<{ book_first_confession_seat: number }>(
      parishioner,
      'select public.book_first_confession_seat($1)',
      [slot],
    );
    const second = await as<{ book_first_confession_seat: number }>(
      delegate,
      'select public.book_first_confession_seat($1)',
      [slot],
    );
    expect(first.rows[0].book_first_confession_seat).toBe(1);
    expect(second.rows[0].book_first_confession_seat).toBe(2);
    await expect(as(developer, 'select public.book_first_confession_seat($1)', [slot]))
      .rejects.toThrow(/Nu mai sunt locuri/);
  });

  it('numără doar enoriașii activi și expiră heartbeat-urile vechi', async () => {
    const first = await as<{ heartbeat_confession_presence: number }>(
      parishioner,
      'select public.heartbeat_confession_presence($1)',
      ['alexandru_gherasim'],
    );
    expect(first.rows[0].heartbeat_confession_presence).toBe(1);

    const second = await as<{ heartbeat_confession_presence: number }>(
      delegate,
      'select public.heartbeat_confession_presence($1)',
      ['alexandru_gherasim'],
    );
    expect(second.rows[0].heartbeat_confession_presence).toBe(2);

    const priestCount = await as<{ heartbeat_confession_presence: number }>(
      priest,
      'select public.heartbeat_confession_presence($1)',
      ['alexandru_gherasim'],
    );
    expect(priestCount.rows[0].heartbeat_confession_presence).toBe(2);
    await expect(as(priest, 'select * from public.confession_presence')).rejects.toThrow();

    await db.query(`update public.confession_presence set last_seen_at = now() - interval '1 minute' where profile_id = $1`, [parishioner]);
    const expired = await as<{ heartbeat_confession_presence: number }>(
      priest,
      'select public.heartbeat_confession_presence($1)',
      ['alexandru_gherasim'],
    );
    expect(expired.rows[0].heartbeat_confession_presence).toBe(1);
  });

  it('refuză programări la mai puțin de 5 zile la preotul asignat', async () => {
    const createOn = async (priestKey: string, day: string, hour = '08') => {
      const { rows } = await as<{ id: string }>(developer,
        'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2, 15) as id',
        [priestKey, `${day} ${hour}:00:00`, `${day} ${hour}:30:00`],
      );
      return rows[0].id;
    };
    const firstDay = await createOn('alexandru_gherasim', '2027-03-10');
    const sameDay = await createOn('alexandru_gherasim', '2027-03-10', '09');
    const nextServiceDay = await createOn('alexandru_gherasim', '2027-03-13');

    await as(parishioner, 'select public.book_confession_seat($1, 1)', [firstDay]);
    await expect(as(parishioner, 'select public.book_confession_seat($1, 1)', [sameDay]))
      .rejects.toThrow(/cel puțin 5 zile calendaristice/);
    await expect(as(parishioner, 'select public.book_confession_seat($1, 1)', [nextServiceDay]))
      .rejects.toThrow(/cel puțin 5 zile calendaristice/);
  });

  it('refuză la 4 zile, permite exact 5 zile și permite altă programare după anulare', async () => {
    const createOn = async (day: string) => {
      const { rows } = await as<{ id: string }>(developer,
        'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2, 15) as id',
        ['alexandru_gherasim', `${day} 08:00:00`, `${day} 08:30:00`],
      );
      return rows[0].id;
    };
    const firstDay = await createOn('2027-04-10');
    const fourDaysLater = await createOn('2027-04-14');
    const nonconsecutiveDay = await createOn('2027-04-15');

    const firstBooking = await as<{ book_confession_seat: string }>(
      parishioner,
      'select public.book_confession_seat($1, 1)',
      [firstDay],
    );
    await expect(as(parishioner, 'select public.book_confession_seat($1, 1)', [fourDaysLater]))
      .rejects.toThrow(/cel puțin 5 zile calendaristice/);
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [nonconsecutiveDay]);

    const anotherParishioner = await createUser(db, 'Enoriaș Anulare Test');
    const bookingToCancel = await as<{ book_confession_seat: string }>(
      anotherParishioner,
      'select public.book_confession_seat($1, 2)',
      [firstDay],
    );
    await as(anotherParishioner,
      'select public.cancel_confession_booking($1)',
      [bookingToCancel.rows[0].book_confession_seat],
    );
    await as(anotherParishioner, 'select public.book_confession_seat($1, 2)', [nonconsecutiveDay]);
    expect(firstBooking.rows[0].book_confession_seat).toBeTruthy();
  });
});