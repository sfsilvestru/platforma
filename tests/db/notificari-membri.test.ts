import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let priest: string;
let owner: string;
let member: string;
let group: string;

beforeEach(async () => {
  db = await createTestDatabase();
  priest = await createUser(db, 'Pr. Membri');
  owner = await createUser(db, 'Cap Familie Membri');
  member = await createUser(db, 'Copil Membri');
  await db.query("update public.profiles set role = 'preot' where id = $1", [priest]);
  await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
  await db.query("insert into public.user_functions (user_id, function_key) values ($1, 'familie.administrare')", [owner]);
  group = (await db.query<{ id: string }>(
    "insert into public.groups (kind, name, owner_id, status) values ('familie', $1, $2, 'aprobat') returning id",
    [seal('Familia Membri'), owner],
  )).rows[0].id;
  await db.query(
    `insert into public.group_members (group_id, profile_id, group_kind, consented_at, approved_at)
     values ($1, $2, 'familie', now(), now()), ($1, $3, 'familie', now(), now())`,
    [group, owner, member],
  );
  await db.query('update public.group_members set is_admin = true where group_id = $1 and profile_id = $2', [group, owner]);
  await db.query('update public.group_members set delegate_all_admins = true where group_id = $1 and profile_id = $2', [group, member]);
});

const as = async <T extends Record<string, unknown> = Record<string, unknown>>(actor: string, sql: string, params: unknown[] = []) =>
  (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;

async function todaySlotWithMember() {
  const slot = (await db.query<{ id: string }>(
    `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count)
     values ('alexandru_gherasim', (now() at time zone 'Europe/Bucharest')::date + time '00:05',
       (now() at time zone 'Europe/Bucharest')::date + time '00:35', 2) returning id`,
  )).rows[0].id;
  await db.query('insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 1)', [slot, member]);
  return slot;
}

describe('notificările membrilor pentru administratorul grupului', () => {
  it('chemarea membrului ajunge la administrator doar dacă a ales asta', async () => {
    await as(owner, 'select public.save_push_subscription($1, $2)', [lookup('telefon-parinte'), seal('{"endpoint":"p"}')]);
    expect(await as(owner, 'select * from public.group_member_notification_settings()')).toEqual([]);
    await expect(as(member, 'select public.set_group_member_notifications($1, $2, true)', [group, owner])).rejects.toThrow(/Neautorizat/);

    const slot = await todaySlotWithMember();
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    expect(await as(priest, 'select * from public.claim_push_messages(10)')).toEqual([]);

    await as(owner, 'select public.set_group_member_notifications($1, $2, true)', [group, member]);
    expect(await as(owner, 'select group_id, member_profile_id from public.group_member_notification_settings()'))
      .toEqual([{ group_id: group, member_profile_id: member }]);
    await db.query("update public.confession_notices set created_at = now() - interval '2 minutes'");
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    expect(await as(priest, 'select topic from public.claim_push_messages(10)')).toEqual([{ topic: 'chemare' }]);

    // Retragerea calității de administrator șterge și alegerile lui.
    await db.query('update public.group_members set is_admin = false where group_id = $1 and profile_id = $2', [group, owner]);
    expect((await db.query('select 1 from public.group_notification_forwards')).rows).toEqual([]);
  });

  it('administratorul secundar poate activa notificările și este destinatar', async () => {
    await as(owner, 'select public.set_group_member_admin($1, $2, true)', [group, member]);
    await as(member, 'select public.save_push_subscription($1, $2)', [lookup('telefon-membru'), seal('{"endpoint":"m"}')]);
    await as(owner, 'select public.save_push_subscription($1, $2)', [lookup('telefon-parinte'), seal('{"endpoint":"p"}')]);
    await expect(as(owner, 'select public.set_group_member_notifications($1, $2, true)', [group, owner])).rejects.toThrow(/invalid/);
    await as(owner, 'select public.set_group_member_notifications($1, $2, true)', [group, member]);
    expect(await as(member, 'select * from public.group_member_notification_settings()')).toEqual([]);
    const slot = await todaySlotWithMember();
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    expect(await as<{ topic: string }>(priest, 'select topic from public.claim_push_messages(10)'))
      .toEqual([{ topic: 'chemare' }, { topic: 'chemare' }]);
  });

  it('administratorul vede în Live locul membrului și chemarea lui', async () => {
    const slot = await todaySlotWithMember();
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    const day = "(now() at time zone 'Europe/Bucharest')::date";
    const rows = await as<{ mine: boolean; represented: boolean; represented_call_at: string | null; represented_name: string | null }>(owner,
      `select mine, represented, represented_call_at, represented_name from public.confession_live_seats('alexandru_gherasim', ${day}) order by seat_number`);
    expect(rows).toEqual([
      { mine: false, represented: true, represented_call_at: expect.anything(), represented_name: 'Copil Membri' },
      { mine: false, represented: false, represented_call_at: null, represented_name: null },
    ]);
    const own = await as<{ mine: boolean; represented: boolean; represented_name: string | null }>(member,
      `select mine, represented, represented_name from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1`);
    expect(own).toEqual([{ mine: true, represented: false, represented_name: null }]);

    await expect(as(priest, 'select public.mark_represented_call_seen($1, 1)', [slot])).rejects.toThrow(/Neautorizat/);
    await as(owner, 'select public.mark_represented_call_seen($1, 1)', [slot]);
    const after = await as<{ represented_call_at: string | null }>(owner,
      `select represented_call_at from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1`);
    expect(after).toEqual([{ represented_call_at: null }]);

    // Confirmarea părintelui rămâne vizibilă (ca văzută) pentru membru, până o ascunde și el.
    const ownCall = `select call_at, call_seen from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1`;
    expect(await as(member, ownCall)).toEqual([{ call_at: expect.anything(), call_seen: true }]);
    await expect(as(priest, 'select public.hide_confession_call($1, 1)', [slot])).rejects.toThrow(/Neautorizat/);
    await as(member, 'select public.hide_confession_call($1, 1)', [slot]);
    expect(await as(member, ownCall)).toEqual([{ call_at: null, call_seen: false }]);

    // O chemare nouă reapare pentru toți.
    await db.query("update public.confession_notices set created_at = now() - interval '2 minutes'");
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    expect(await as(member, ownCall)).toEqual([{ call_at: expect.anything(), call_seen: false }]);
    expect(await as(owner,
      `select represented_call_seen from public.confession_live_seats('alexandru_gherasim', ${day}) where seat_number = 1 and represented_call_at is not null`))
      .toEqual([{ represented_call_seen: false }]);
  });
});

describe('panoul solicitărilor', () => {
  it('lista deschisă din programator marchează solicitările ca văzute', async () => {
    await todaySlotWithMember();
    await as(member, 'select public.send_confession_request($1, $2)', ['alexandru_gherasim', seal('Aș dori un loc')]);
    const rows = await as<{ seen_at: string | null }>(priest, 'select seen_at from public.open_confession_requests($1)', ['alexandru_gherasim']);
    expect(rows).toEqual([{ seen_at: null }]);
    expect(await as(priest, 'select unseen_count, open_count from public.confession_request_counts($1)', ['alexandru_gherasim']))
      .toEqual([{ unseen_count: 0, open_count: 1 }]);
    await expect(as(owner, 'select * from public.open_confession_requests($1)', ['alexandru_gherasim'])).rejects.toThrow(/Neautorizat/);
  });
});
