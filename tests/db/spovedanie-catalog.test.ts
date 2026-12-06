import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let priest: string;
let parishioner: string;
let replacement: string;

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator Catalog');
  priest = await createUser(db, 'Pr. Catalog');
  parishioner = await createUser(db, 'Enoriaș Catalog');
  replacement = await createUser(db, 'Înlocuitor Catalog');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query("update public.profiles set role = 'preot' where id = $1", [priest]);
  await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
});

const as = async <T extends Record<string, unknown> = Record<string, unknown>>(actor: string, sql: string, params: unknown[] = []) =>
  (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;

const account = async (profile: string) =>
  Number((await db.query<{ account_id: number }>('select account_id from public.profiles where id = $1', [profile])).rows[0].account_id);

/** Sesiune publicată la `offsetDays` zile față de azi (negativ = în trecut), cu două locuri de 15 minute. */
async function slotAt(offsetDays: number, hour = '00:05') {
  return (await db.query<{ id: string }>(
    `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count)
     values ('alexandru_gherasim', ((now() at time zone 'Europe/Bucharest')::date + $1::integer) + $2::time,
       ((now() at time zone 'Europe/Bucharest')::date + $1::integer) + $2::time + interval '30 minutes', 2)
     returning id`,
    [offsetDays, hour],
  )).rows[0].id;
}

async function book(slot: string, profile: string, seat = 1) {
  return (await db.query<{ id: string }>(
    'insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, $3) returning id',
    [slot, profile, seat],
  )).rows[0].id;
}

describe('istoric și corecturi', () => {
  it('doar developerul administrează calendarele și folosește nume criptate', async () => {
    await expect(as(priest, 'select public.developer_create_confession_calendar($1)', [seal('Calendar fictiv')])).rejects.toThrow(/Neautorizat/);
    await expect(as(developer, 'select public.developer_create_confession_calendar($1)', ['text necriptat'])).rejects.toThrow(/invalid/);
    const [{ key }] = await as<{ key: string }>(developer, 'select public.developer_create_confession_calendar($1) as key', [seal('Calendar fictiv')]);
    expect(key).toMatch(/^calendar_[a-f0-9]{32}$/);
    await as(developer, 'select public.developer_rename_confession_calendar($1, $2)', [key, seal('Alt nume fictiv')]);
    expect(await as(parishioner, 'select display_name from public.confession_priest_options() where priest_key = $1', [key]))
      .toEqual([{ display_name: seal('Alt nume fictiv') }]);
    await expect(as(priest, 'select public.developer_delete_confession_calendar($1)', [key])).rejects.toThrow(/Neautorizat/);
    await as(developer, 'select public.developer_delete_confession_calendar($1)', [key]);
    expect(await as(parishioner, 'select priest_key from public.confession_priest_options() where priest_key = $1', [key])).toHaveLength(0);
  });

  it('un calendar nou poate fi asociat, editat și folosit pentru programări', async () => {
    const newPriest = await createUser(db, 'Preot Fictiv Nou');
    await db.query("update public.profiles set role = 'preot' where id = $1", [newPriest]);
    const [{ key }] = await as<{ key: string }>(developer, 'select public.developer_create_confession_calendar($1) as key', [seal('Calendar Fictiv')]);
    await as(developer, 'select public.set_confession_priest_profile($1, $2)', [key, newPriest]);
    await as(newPriest, 'select public.start_confession_edit($1)', [key]);
    const [{ id }] = await as<{ id: string }>(newPriest,
      "select public.create_confession_slot($1, (now() at time zone 'Europe/Bucharest') + interval '5 days', (now() at time zone 'Europe/Bucharest') + interval '5 days 30 minutes', 2) as id", [key]);
    await as(newPriest, 'select public.confirm_confession_edit($1)', [key]);
    await as(parishioner, 'select public.set_confession_priest($1)', [key]);
    await as(parishioner, 'select public.book_confession_seat($1, 1)', [id]);
    expect(await as(newPriest, 'select occupied from public.confession_calendar($1, (now() at time zone $2)::date, ((now() at time zone $2)::date + 7)) where item_id = $3 and seat_number = 1', [key, 'Europe/Bucharest', id]))
      .toEqual([{ occupied: true }]);
  });

  it('doar developerul șterge sesiuni și rezervări încheiate, fără a șterge conturile', async () => {
    const past = await slotAt(-3);
    const booking = await book(past, parishioner);
    const future = await slotAt(3);
    const futureBooking = await book(future, replacement);
    await expect(as(priest, 'select public.developer_delete_past_confession_slot($1)', [past])).rejects.toThrow(/Neautorizat/);
    await expect(as(priest, 'select public.developer_delete_past_confession_booking($1)', [booking])).rejects.toThrow(/Neautorizat/);
    await expect(as(developer, 'select public.developer_delete_past_confession_slot($1)', [future])).rejects.toThrow(/inexistentă/);
    await expect(as(developer, 'select public.developer_delete_past_confession_booking($1)', [futureBooking])).rejects.toThrow(/inexistentă/);
    await as(developer, 'select public.developer_delete_past_confession_booking($1)', [booking]);
    expect((await db.query('select 1 from public.confession_bookings where id = $1', [booking])).rows).toHaveLength(0);
    await book(past, parishioner);
    await as(priest, "select public.mark_confession_attendance($1, 1, 'prezent')", [past]);
    await as(developer, 'select public.developer_delete_past_confession_slot($1)', [past]);
    expect((await db.query('select 1 from public.confession_slots where id = $1', [past])).rows).toHaveLength(0);
    expect((await db.query('select 1 from public.profiles where id = $1', [parishioner])).rows).toHaveLength(1);
  });

  it('permite ștergerea unei rezervări încheiate și într-o sesiune încă în desfășurare', async () => {
    const [{ id }] = (await db.query<{ id: string }>(
      `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat)
       values ('alexandru_gherasim', (now() at time zone 'Europe/Bucharest') - interval '20 minutes',
         (now() at time zone 'Europe/Bucharest') + interval '10 minutes', 2, 15) returning id`,
    )).rows;
    const booking = await book(id, parishioner);
    await expect(as(developer, 'select public.developer_delete_past_confession_slot($1)', [id])).rejects.toThrow(/inexistentă/);
    await as(developer, 'select public.developer_delete_past_confession_booking($1)', [booking]);
    expect((await db.query('select 1 from public.confession_bookings where id = $1', [booking])).rows).toHaveLength(0);
  });

  it('ștergerea calendarului elimină programările și asignarea, dar nu conturile', async () => {
    const slot = await slotAt(-3);
    await book(slot, parishioner);
    await as(priest, "select public.mark_confession_attendance($1, 1, 'prezent')", [slot]);
    await db.query("update public.profiles set confession_priest_key = 'alexandru_gherasim' where id = $1", [parishioner]);
    await as(developer, 'select public.developer_delete_confession_calendar($1)', ['alexandru_gherasim']);
    expect((await db.query('select 1 from public.confession_slots where id = $1', [slot])).rows).toHaveLength(0);
    expect((await db.query('select 1 from public.confession_bookings where profile_id = $1', [parishioner])).rows).toHaveLength(0);
    expect((await db.query('select confession_priest_key from public.profiles where id = $1', [parishioner])).rows)
      .toEqual([{ confession_priest_key: null }]);
  });

  it('programatorul arată și locurile trecute, marcate ca trecute, cu prezența pentru cine vede numele', async () => {
    const past = await slotAt(-3);
    await book(past, parishioner);
    await as(priest, "select public.mark_confession_attendance($1, 1, 'prezent')", [past]);
    const from = (await db.query<{ d: string }>("select ((now() at time zone 'Europe/Bucharest')::date - 5)::text as d")).rows[0].d;
    const until = (await db.query<{ d: string }>("select ((now() at time zone 'Europe/Bucharest')::date + 1)::text as d")).rows[0].d;
    const query = 'select seat_number, occupied, past, attendance from public.confession_calendar($1, $2::date, $3::date) where item_type = \'slot\' order by seat_number';

    expect(await as(priest, query, ['alexandru_gherasim', from, until])).toEqual([
      { seat_number: 1, occupied: true, past: true, attendance: 'prezent' },
      { seat_number: 2, occupied: false, past: true, attendance: null },
    ]);
    expect((await as(replacement, query, ['alexandru_gherasim', from, until]))[0]).toEqual(
      { seat_number: 1, occupied: true, past: true, attendance: null },
    );
  });

  it('doar developerul înlocuiește sau șterge programări, inclusiv din trecut', async () => {
    const past = await slotAt(-3);
    const booking = await book(past, parishioner);
    await expect(as(priest, 'select public.developer_set_confession_booking($1, 1, $2)', [past, await account(replacement)]))
      .rejects.toThrow(/Neautorizat/);
    await expect(as(priest, 'select public.developer_delete_confession_booking($1)', [booking])).rejects.toThrow(/Neautorizat/);

    await as(priest, "select public.mark_confession_attendance($1, 1, 'absent')", [past]);
    await as(developer, 'select public.developer_set_confession_booking($1, 1, $2)', [past, await account(replacement)]);
    const seats = await db.query('select profile_id from public.confession_bookings where slot_id = $1', [past]);
    expect(seats.rows).toEqual([{ profile_id: replacement }]);
    expect((await db.query('select 1 from public.confession_attendance where slot_id = $1', [past])).rows).toHaveLength(0);

    const current = (await db.query<{ id: string }>('select id from public.confession_bookings where slot_id = $1', [past])).rows[0].id;
    await as(developer, 'select public.developer_delete_confession_booking($1)', [current]);
    expect((await db.query('select 1 from public.confession_bookings where slot_id = $1', [past])).rows).toHaveLength(0);
  });
});

describe('chemarea înlocuitorului', () => {
  it('înlocuitorul cu cont este chemat, își vede locul și confirmă chemarea', async () => {
    const slot = await slotAt(0);
    await book(slot, parishioner);
    await as(priest, 'select public.replace_confession_attendee($1, 1, $2, null)', [slot, await account(replacement)]);
    await as(replacement, 'select public.save_push_subscription($1, $2)', [lookup('telefon-inlocuitor'), seal('{"endpoint":"x"}')]);

    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    const day = "(now() at time zone 'Europe/Bucharest')::date";
    const mine = await as<{ mine: boolean; my_booking_id: string | null; call_at: string | null }>(replacement,
      `select mine, my_booking_id, call_at from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1`);
    expect(mine).toEqual([{ mine: true, my_booking_id: null, call_at: expect.anything() }]);
    const holder = await as<{ mine: boolean; my_replaced: boolean; call_at: string | null }>(parishioner,
      `select mine, my_replaced, call_at from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1`);
    expect(holder).toEqual([{ mine: true, my_replaced: true, call_at: null }]);

    const priestView = await as<{ call_at: string | null; call_seen: boolean }>(priest,
      `select call_at, call_seen from public.confession_session_seats('alexandru_gherasim', ${day}) where seat_number = 1`);
    expect(priestView).toEqual([{ call_at: expect.anything(), call_seen: false }]);
    expect(await as(priest, 'select topic from public.claim_push_messages(10)')).toEqual([{ topic: 'chemare' }]);

    await expect(as(parishioner, 'select public.mark_confession_call_seen($1, 1)', [slot])).rejects.toThrow(/Neautorizat/);
    await as(replacement, 'select public.mark_confession_call_seen($1, 1)', [slot]);
    expect((await as(priest,
      `select call_seen from public.confession_session_seats('alexandru_gherasim', ${day}) where seat_number = 1`))[0])
      .toEqual({ call_seen: true });
  });

  it('o persoană fără cont nu poate fi chemată', async () => {
    const slot = await slotAt(0);
    await as(priest, 'select public.replace_confession_attendee($1, 2, null, $2)', [slot, seal('Persoană Externă')]);
    await expect(as(priest, 'select public.call_confession_attendee($1, 2)', [slot])).rejects.toThrow(/fără cont|nu are cont/);
  });
});

describe('catalogul spovedaniilor', () => {
  it('numără prezențele, absențele și programările nemarcate pe persoană, cu ultima spovedanie', async () => {
    const first = await slotAt(-20);
    const second = await slotAt(-10);
    const future = await slotAt(5);
    await book(first, parishioner);
    await book(second, parishioner);
    await book(future, parishioner);
    await book(second, replacement, 2);
    await as(priest, "select public.mark_confession_attendance($1, 1, 'prezent')", [first]);
    await as(priest, "select public.mark_confession_attendance($1, 1, 'absent')", [second]);
    await as(priest, 'select public.replace_confession_attendee($1, 2, $2, null)', [second, await account(developer)]).catch(() => undefined);

    const range = (await db.query<{ f: string; u: string }>(
      "select ((now() at time zone 'Europe/Bucharest')::date - 60)::text as f, ((now() at time zone 'Europe/Bucharest')::date + 30)::text as u",
    )).rows[0];
    await expect(as(parishioner, 'select * from public.confession_catalog($1, $2::date, $3::date)', ['alexandru_gherasim', range.f, range.u]))
      .rejects.toThrow(/Neautorizat/);
    const rows = await as<{ profile_id: string; present_count: number; absent_count: number; unmarked_count: number; last_present: string | null; entries: unknown[] }>(
      priest,
      'select profile_id, present_count, absent_count, unmarked_count, last_present::text, entries from public.confession_catalog($1, $2::date, $3::date)',
      ['alexandru_gherasim', range.f, range.u],
    );
    const own = rows.find((row) => row.profile_id === parishioner);
    expect(own).toMatchObject({ present_count: 1, absent_count: 1, unmarked_count: 1, last_present: expect.any(String) });
    expect(own?.entries).toHaveLength(3);
    expect(rows.find((row) => row.profile_id === replacement)).toMatchObject({ present_count: 0, unmarked_count: 1 });
  });
});

describe('solicitări către preot', () => {
  it('enoriașul trimite solicitări criptate, cu limită; preotul le vede, le marchează văzute și rezolvate', async () => {
    const slot = await slotAt(2);
    await book(slot, parishioner);
    await expect(as(parishioner, 'select public.send_confession_request($1, $2)', ['alexandru_gherasim', 'text necriptat']))
      .rejects.toThrow(/Cerere invalidă/);
    await expect(as(parishioner, 'select public.send_confession_request($1, $2)', ['adrian_argintariu', seal('mesaj')]))
      .rejects.toThrow(/duhovnicului ales/);

    const [{ id }] = await as<{ id: string }>(parishioner, 'select public.send_confession_request($1, $2) as id', ['alexandru_gherasim', seal('Aș putea veni sâmbătă?')]);
    await expect(as(parishioner, 'select public.send_confession_request($1, $2)', ['alexandru_gherasim', seal('Încă una')]))
      .rejects.toThrow(/Prea multe/);

    expect(await as(priest, 'select unseen_count, open_count from public.confession_request_counts($1)', ['alexandru_gherasim']))
      .toEqual([{ unseen_count: 1, open_count: 1 }]);
    await expect(as(parishioner, 'select * from public.confession_requests_for($1)', ['alexandru_gherasim'])).rejects.toThrow(/Neautorizat/);
    expect(await as(priest, 'select profile_id, message from public.confession_requests_for($1)', ['alexandru_gherasim']))
      .toEqual([{ profile_id: parishioner, message: seal('Aș putea veni sâmbătă?') }]);

    expect(await as(priest, 'select public.mark_confession_requests_seen($1) as n', ['alexandru_gherasim'])).toEqual([{ n: 1 }]);
    await as(priest, 'select public.resolve_confession_request($1, true)', [id]);
    expect(await as(parishioner, 'select seen, resolved from public.my_confession_requests($1)', ['alexandru_gherasim']))
      .toEqual([{ seen: true, resolved: true }]);
    expect(await as(priest, 'select unseen_count, open_count from public.confession_request_counts($1)', ['alexandru_gherasim']))
      .toEqual([{ unseen_count: 0, open_count: 0 }]);
  });
});
