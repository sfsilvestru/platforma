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
});