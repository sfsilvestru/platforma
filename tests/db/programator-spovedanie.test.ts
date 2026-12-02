import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, seal } from './harness';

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
  // Sesiunile se creează doar în editare; testele care nu verifică editarea pornesc cu ea deschisă.
  await db.query('insert into public.confession_edit_sessions (priest_key) select priest_key from public.confession_priests');
});

async function publish() {
  await db.query('update public.confession_slots set published_at = now() where published_at is null');
}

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
  await publish();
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
    await publish();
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
    await publish();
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
    await publish();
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
    await publish();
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

    await publish();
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
      await publish();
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
      await publish();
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

  it('ștergerea sesiunii păstrează programarea ca inactivă, fără restricția intervalului minim', async () => {
    const slot = await createSlot();
    const booked = await as<{ id: string }>(parishioner, 'select public.book_confession_seat($1, 2) as id', [slot]);
    const booking = booked.rows[0].id;

    await as(priest, 'select public.delete_confession_slot($1)', [slot]);

    const mine = await as<{ booking_id: string; starts_at: string; ends_at: string; active: boolean; priest_name: string }>(
      parishioner,
      'select booking_id, starts_at::text, ends_at::text, active, priest_name from public.confession_my_bookings()',
    );
    expect(mine.rows).toEqual([{
      booking_id: booking,
      starts_at: '2027-01-15 10:15:00',
      ends_at: '2027-01-15 10:30:00',
      active: false,
      priest_name: 'Pr. Alexandru Gherasim',
    }]);
    const restricted = await as(parishioner,
      'select * from public.confession_restricted_booking_days($1::date, $2::date)',
      ['2027-01-11', '2027-01-19'],
    );
    expect(restricted.rows).toEqual([]);
    const inactive = await as<{ booked_by: string; seat_number: number }>(priest,
      'select booked_by, seat_number from public.confession_inactive_bookings($1, $2, $3)',
      ['alexandru_gherasim', '2027-01-11', '2027-01-17'],
    );
    expect(inactive.rows).toEqual([{ booked_by: 'Enoriaș Test', seat_number: 2 }]);
    await expect(as(delegate, 'select * from public.confession_inactive_bookings($1, $2, $3)', [
      'alexandru_gherasim', '2027-01-11', '2027-01-17',
    ])).rejects.toThrow(/Neautorizat/);

    const replacement = await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1) as id',
      ['alexandru_gherasim', '2027-01-16 10:00:00', '2027-01-16 10:30:00'],
    );
    await publish();
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [replacement.rows[0].id]);

    await expect(as(priest, 'select public.cancel_confession_booking($1)', [booking])).rejects.toThrow(/Neautorizat/);
    await as(parishioner, 'select public.cancel_confession_booking($1)', [booking]);
    const remaining = await as<{ active: boolean }>(parishioner, 'select active from public.confession_my_bookings()');
    expect(remaining.rows).toEqual([{ active: true }]);
  });

  it('consemnează prezența, absența și înlocuirea pe locurile sesiunii de azi', async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat)
       values ('alexandru_gherasim', (now() at time zone 'Europe/Bucharest')::date + time '06:00',
         (now() at time zone 'Europe/Bucharest')::date + time '06:45', 3, 15)
       returning id`,
    );
    const slot = rows[0].id;
    await db.query('insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 1)', [slot, parishioner]);
    const delegateAccount = (await db.query<{ account_id: number }>(
      'select account_id from public.profiles where id = $1', [delegate],
    )).rows[0].account_id;
    const seats = async () => (await as<{ seat_number: number; booked_by: string | null; status: string | null; attendee_name: string | null; attendee_external: boolean }>(
      priest,
      'select seat_number, booked_by, status, attendee_name, attendee_external from public.confession_session_seats($1, (now() at time zone \'Europe/Bucharest\')::date)',
      ['alexandru_gherasim'],
    )).rows;

    await as(priest, 'select public.mark_confession_attendance($1, 1, $2)', [slot, 'absent']);
    await expect(as(priest, 'select public.mark_confession_attendance($1, 2, $2)', [slot, 'prezent']))
      .rejects.toThrow(/Locul este liber/);
    await as(priest, 'select public.replace_confession_attendee($1, 2, $2, null)', [slot, delegateAccount]);
    await as(priest, 'select public.replace_confession_attendee($1, 3, null, $2)', [slot, seal('Vizitator Extern')]);
    await expect(as(priest, 'select public.replace_confession_attendee($1, 3, null, $2)', [slot, 'Nume în clar']))
      .rejects.toThrow(/Nume invalid/);
    await expect(as(parishioner, 'select public.mark_confession_attendance($1, 1, $2)', [slot, 'prezent']))
      .rejects.toThrow(/Neautorizat/);

    expect(await seats()).toEqual([
      { seat_number: 1, booked_by: 'Enoriaș Test', status: 'absent', attendee_name: null, attendee_external: false },
      { seat_number: 2, booked_by: null, status: 'prezent', attendee_name: 'Ajutor Test', attendee_external: false },
      { seat_number: 3, booked_by: null, status: 'prezent', attendee_name: seal('Vizitator Extern'), attendee_external: true },
    ]);

    const exported = await as<{ data: { programari_spovedanie: { prezenta: string | null }[] } }>(
      parishioner, 'select public.personal_data_export($1) as data', [parishioner],
    );
    expect(exported.rows[0].data.programari_spovedanie).toMatchObject([{ prezenta: 'absent' }]);

    await as(priest, 'select public.replace_confession_attendee($1, 2, null, null)', [slot]);
    await as(priest, 'select public.mark_confession_attendance($1, 1, null)', [slot]);
    expect((await seats()).slice(0, 2)).toEqual([
      { seat_number: 1, booked_by: 'Enoriaș Test', status: null, attendee_name: null, attendee_external: false },
      { seat_number: 2, booked_by: null, status: null, attendee_name: null, attendee_external: false },
    ]);

    await expect(as(priest, 'select public.mark_confession_attendance($1, 1, $2)', [await createSlot(), 'prezent']))
      .rejects.toThrow(/Loc invalid/);
    const candidates = await as<{ profile_id: string; assigned: boolean }>(priest,
      'select profile_id, assigned from public.confession_attendee_candidates($1)', ['alexandru_gherasim'],
    );
    expect(candidates.rows.find((row) => row.profile_id === parishioner)?.assigned).toBe(true);
    await as(priest, 'select public.set_confession_delegate($1, $2, true)', ['alexandru_gherasim', delegate]);
    await expect(as(delegate, 'select * from public.confession_attendee_candidates($1)', ['alexandru_gherasim']))
      .rejects.toThrow(/Neautorizat/);
  });

  it('Spovedanie Live: anunțurile enoriașului, chemarea preotului și progresul fără nume', async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat)
       select 'alexandru_gherasim', start_at, start_at + interval '240 minutes', 2, 120
       from (select greatest(date_trunc('day', now() at time zone 'Europe/Bucharest'),
         date_trunc('minute', now() at time zone 'Europe/Bucharest') - interval '1 minute') as start_at) t
       returning id`,
    );
    const slot = rows[0].id;
    const booking = (await db.query<{ id: string }>(
      'insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 1) returning id', [slot, parishioner],
    )).rows[0].id;
    const otherBooking = (await db.query<{ id: string }>(
      'insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 2) returning id', [slot, delegate],
    )).rows[0].id;
    const today = "(now() at time zone 'Europe/Bucharest')::date";

    await as(parishioner, 'select public.send_confession_notice($1, $2, $3)', [booking, 'intarziere', 10]);
    await expect(as(parishioner, 'select public.send_confession_notice($1, $2, null)', [booking, 'intarziere']))
      .rejects.toThrow(/Notificare invalidă/);
    await expect(as(delegate, 'select public.send_confession_notice($1, $2, null)', [otherBooking, 'sosire']))
      .rejects.toThrow(/cel mult o oră/);
    await expect(as(parishioner, 'select public.send_confession_notice($1, $2, null)', [otherBooking, 'absenta']))
      .rejects.toThrow(/Neautorizat/);
    await expect(as(parishioner, 'select public.call_confession_attendee($1, 1)', [slot])).rejects.toThrow(/Neautorizat/);

    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    const calls = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.confession_notices where booking_id = $1 and kind = 'chemare'", [booking],
    );
    expect(calls.rows[0].count).toBe(1);

    const live = async (actor: string) => (await as<{ seat_number: number; occupied: boolean; done: boolean; mine: boolean; my_booking_id: string | null; call_at: string | null; notice_kind: string | null }>(
      actor,
      `select seat_number, occupied, done, mine, my_booking_id, call_at, notice_kind from public.confession_live_seats($1, ${today})`,
      ['alexandru_gherasim'],
    )).rows;
    const before = await live(parishioner);
    expect(before[0]).toMatchObject({ mine: true, my_booking_id: booking, notice_kind: 'intarziere' });
    expect(before[0].call_at).not.toBeNull();
    expect(before[1]).toEqual({ seat_number: 2, occupied: true, done: false, mine: false, my_booking_id: null, call_at: null, notice_kind: null });

    await as(parishioner, 'select public.mark_confession_notices_seen($1)', [booking]);
    await as(priest, 'select public.mark_confession_attendance($1, 2, $2)', [slot, 'prezent']);
    const after = await live(parishioner);
    expect(after[0].call_at).toBeNull();
    expect(after[1].done).toBe(true);

    const priestView = async () => (await as<{ notice_kind: string; notice_delay: number; notice_seen: boolean; call_seen: boolean }>(
      priest,
      `select notice_kind, notice_delay, notice_seen, call_seen from public.confession_session_seats($1, ${today}) where seat_number = 1`,
      ['alexandru_gherasim'],
    )).rows[0];
    expect(await priestView()).toEqual({ notice_kind: 'intarziere', notice_delay: 10, notice_seen: false, call_seen: true });
    await as(priest, 'select public.mark_confession_notices_seen($1)', [booking]);
    expect((await priestView()).notice_seen).toBe(true);
    await expect(as(delegate, 'select public.mark_confession_notices_seen($1)', [booking])).rejects.toThrow(/Neautorizat/);
  });

  it('editarea: sesiunile noi se publică la confirmare, iar notificările se calculează net', async () => {
    await db.query("delete from public.confession_edit_sessions where priest_key = 'alexandru_gherasim'");
    const other = await createUser(db, 'Enoriaș Doi');
    const third = await createUser(db, 'Enoriaș Trei');
    const accountOf = async (profile: string) => (await db.query<{ account_id: number }>(
      'select account_id from public.profiles where id = $1', [profile],
    )).rows[0].account_id;
    const create = () => as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2, 15) as id',
      ['alexandru_gherasim', '2027-06-10 10:00:00', '2027-06-10 10:30:00'],
    );
    const state = async () => (await as<{ is_editing: boolean; unpublished_sessions: number; unannounced_sessions: number; queued_notifications: number }>(
      priest,
      'select is_editing, unpublished_sessions, unannounced_sessions, queued_notifications from public.confession_edit_state($1)',
      ['alexandru_gherasim'],
    )).rows[0];

    await expect(create()).rejects.toThrow(/Porniți editarea/);
    await expect(as(parishioner, 'select public.start_confession_edit($1)', ['alexandru_gherasim'])).rejects.toThrow(/Neautorizat/);
    await as(priest, 'select public.start_confession_edit($1)', ['alexandru_gherasim']);
    const slot = (await create()).rows[0].id;
    expect(await state()).toMatchObject({ is_editing: true, unpublished_sessions: 1 });

    const hidden = await as(parishioner, 'select * from public.confession_calendar($1, $2, $3)', ['alexandru_gherasim', '2027-06-10', '2027-06-10']);
    expect(hidden.rows).toEqual([]);
    await expect(as(parishioner, 'select public.book_confession_seat($1, 1)', [slot])).rejects.toThrow(/Interval indisponibil/);

    const confirmed = await as<{ published_sessions: number; notified_profiles: number }>(priest,
      'select * from public.confirm_confession_edit($1)', ['alexandru_gherasim']);
    expect(confirmed.rows[0]).toEqual({ published_sessions: 1, notified_profiles: 0 });
    expect(await state()).toMatchObject({ is_editing: false, unpublished_sessions: 0, unannounced_sessions: 1 });

    const original = (await as<{ id: string }>(parishioner, 'select public.book_confession_seat($1, 1) as id', [slot])).rows[0].id;
    await expect(as(priest, 'select public.assign_confession_seat($1, 1, $2)', [slot, await accountOf(other)]))
      .rejects.toThrow(/Porniți editarea/);

    await as(priest, 'select public.start_confession_edit($1)', ['alexandru_gherasim']);
    await as(priest, 'select public.assign_confession_seat($1, 1, $2)', [slot, await accountOf(other)]);
    const temporary = (await as<{ id: string }>(priest, 'select public.assign_confession_seat($1, 2, $2) as id', [slot, await accountOf(third)])).rows[0].id;
    await as(priest, 'select public.manager_cancel_confession_booking($1)', [temporary]);

    // Locurile se actualizează imediat pentru enoriași, înainte de confirmare.
    const mine = await as<{ booking_id: string; active: boolean }>(parishioner, 'select booking_id, active from public.confession_my_bookings()');
    expect(mine.rows).toEqual([{ booking_id: original, active: false }]);
    const live = await as<{ seat_number: number; occupied: boolean }>(third,
      'select seat_number, occupied from public.confession_calendar($1, $2, $3)', ['alexandru_gherasim', '2027-06-10', '2027-06-10']);
    expect(live.rows).toEqual([{ seat_number: 1, occupied: true }, { seat_number: 2, occupied: false }]);
    expect((await db.query('select 1 from public.confession_notifications')).rows).toEqual([]);

    const second = await as<{ published_sessions: number; notified_profiles: number }>(priest,
      'select * from public.confirm_confession_edit($1)', ['alexandru_gherasim']);
    expect(second.rows[0]).toEqual({ published_sessions: 0, notified_profiles: 2 });

    await expect(as(delegate, 'select * from public.claim_confession_notifications($1, 10)', ['alexandru_gherasim'])).rejects.toThrow(/Neautorizat/);
    const claimed = await as<{ notification_kind: string; was_cancelled: boolean; was_added: boolean; was_moved: boolean; recipient_email: string | null }>(
      priest, 'select * from public.claim_confession_notifications($1, 10)', ['alexandru_gherasim'],
    );
    expect(claimed.rows.map(({ was_cancelled, was_added, was_moved }) => ({ was_cancelled, was_added, was_moved }))
      .sort((a, b) => Number(a.was_added) - Number(b.was_added))).toEqual([
      { was_cancelled: true, was_added: false, was_moved: false },
      { was_cancelled: false, was_added: true, was_moved: false },
    ]);
    expect((await state()).queued_notifications).toBe(0);
  });

  it('gestionarul pune doar enoriași asignați lui sau fără duhovnic și ignoră intervalul minim', async () => {
    const other = await createUser(db, 'Enoriaș Alt Preot');
    const account = (await db.query<{ account_id: number }>('select account_id from public.profiles where id = $1', [other])).rows[0].account_id;
    await db.query("update public.profiles set confession_priest_key = 'adrian_argintariu' where id = $1", [other]);
    const create = async (day: string) => (await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1, 15) as id',
      ['alexandru_gherasim', `${day} 10:00:00`, `${day} 10:30:00`],
    )).rows[0].id;
    const first = await create('2027-07-01');
    const second = await create('2027-07-02');
    await expect(as(priest, 'select public.assign_confession_seat($1, 1, $2)', [first, account])).rejects.toThrow(/duhovnicul ales/);

    const parishionerAccount = (await db.query<{ account_id: number }>('select account_id from public.profiles where id = $1', [parishioner])).rows[0].account_id;
    await as(priest, 'select public.assign_confession_seat($1, 1, $2)', [first, parishionerAccount]);
    await as(priest, 'select public.assign_confession_seat($1, 1, $2)', [second, parishionerAccount]);
    const candidates = await as<{ profile_id: string }>(priest, 'select profile_id from public.confession_booking_candidates($1)', ['alexandru_gherasim']);
    expect(candidates.rows.map((row) => row.profile_id)).toContain(parishioner);
    expect(candidates.rows.map((row) => row.profile_id)).not.toContain(other);
  });

  it('intervalul minim poate fi dezactivat, iar notificarea de locuri noi ajunge la enoriașii asignați', async () => {
    await expect(as(delegate, 'select public.update_confession_priest_eligibility($1, false, 5)', ['alexandru_gherasim'])).rejects.toThrow(/Neautorizat/);
    await as(priest, 'select public.update_confession_priest_eligibility($1, false, 7)', ['alexandru_gherasim']);
    const eligibility = await as(priest, 'select * from public.confession_priest_eligibility($1)', ['alexandru_gherasim']);
    expect(eligibility.rows).toEqual([{ minimum_days: 7, minimum_enabled: false }]);

    const create = async (day: string) => (await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1, 15) as id',
      ['alexandru_gherasim', `${day} 10:00:00`, `${day} 10:30:00`],
    )).rows[0].id;
    const first = await create('2027-08-01');
    const second = await create('2027-08-02');
    await as(priest, 'select * from public.confirm_confession_edit($1)', ['alexandru_gherasim']);
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [first]);
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [second]);
    const assignment = await as(parishioner, 'select minimum_booking_interval_days from public.confession_my_assignment()');
    expect(assignment.rows).toEqual([{ minimum_booking_interval_days: null }]);
    const restricted = await as(parishioner, 'select * from public.confession_restricted_booking_days($1::date, $2::date)', ['2027-07-30', '2027-08-05']);
    expect(restricted.rows).toEqual([]);

    await db.query('update public.profiles set email = $2 where id = $1', [parishioner, seal('enorias@example.org')]);
    const recipients = await as<{ count: number }>(priest, 'select public.start_confession_places_announcement($1) as count', ['alexandru_gherasim']);
    expect(recipients.rows[0].count).toBe(1);
    await expect(as(priest, 'select public.start_confession_places_announcement($1)', ['alexandru_gherasim'])).rejects.toThrow(/Nu există locuri noi/);
    const claimed = await as<{ notification_kind: string; recipient_email: string }>(priest,
      'select notification_kind, recipient_email from public.claim_confession_notifications($1, 10)', ['alexandru_gherasim']);
    expect(claimed.rows).toEqual([{ notification_kind: 'locuri_noi', recipient_email: seal('enorias@example.org') }]);

    const days = await as(priest, 'select session_day::text, sessions, booked, unpublished from public.confession_session_days($1, $2, $3)', ['alexandru_gherasim', '2027-07-01', '2027-09-30']);
    expect(days.rows).toEqual([
      { session_day: '2027-08-01', sessions: 1, booked: 1, unpublished: 0 },
      { session_day: '2027-08-02', sessions: 1, booked: 1, unpublished: 0 },
    ]);
  });
});