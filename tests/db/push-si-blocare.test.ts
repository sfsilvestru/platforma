import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let priest: string;
let parishioner: string;
let other: string;

beforeEach(async () => {
  db = await createTestDatabase();
  priest = await createUser(db, 'Pr. Push Test');
  parishioner = await createUser(db, 'Enoriaș Push');
  other = await createUser(db, 'Alt Enoriaș Push');
  await db.query("update public.profiles set role = 'preot' where id = $1", [priest]);
  await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
});

const as = async <T extends Record<string, unknown> = Record<string, unknown>>(actor: string | null, sql: string, params: unknown[] = []) =>
  (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;

async function subscribe(actor: string, device: string) {
  await as(actor, 'select public.save_push_subscription($1, $2)', [lookup(device), seal(`{"endpoint":"${device}"}`)]);
}

async function slotWithBooking() {
  await db.query('insert into public.confession_edit_sessions (priest_key) values ($1)', ['alexandru_gherasim']);
  const slot = (await as<{ id: string }>(priest,
    'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2) as id',
    ['alexandru_gherasim', '2027-03-10 10:00:00', '2027-03-10 10:30:00'],
  ))[0].id;
  await as(priest, 'select * from public.confirm_confession_edit($1)', ['alexandru_gherasim']);
  await as(parishioner, 'select public.book_confession_seat($1, 1)', [slot]);
  return slot;
}

/** Chemarea se face doar în ziua sesiunii. */
async function moveToToday(slot: string) {
  await db.query(
    `update public.confession_slots set starts_at = (now() at time zone 'Europe/Bucharest')::date + time '00:01',
       ends_at = (now() at time zone 'Europe/Bucharest')::date + time '00:31' where id = $1`, [slot],
  );
}

describe('notificări push', () => {
  it('abonamentele aparțin utilizatorului autentificat și se mută la reautentificare pe același dispozitiv', async () => {
    await expect(as(null, 'select public.save_push_subscription($1, $2)', [lookup('d1'), seal('x')])).rejects.toThrow(/permission denied|Neautorizat/);
    await expect(as(parishioner, 'select public.save_push_subscription($1, $2)', [lookup('d1'), 'necriptat']))
      .rejects.toThrow(/Abonament invalid/);
    await subscribe(parishioner, 'd1');
    await subscribe(other, 'd1');
    const owners = await db.query<{ profile_id: string }>('select profile_id from public.push_subscriptions');
    expect(owners.rows).toEqual([{ profile_id: other }]);

    await as(parishioner, 'select public.delete_push_subscription($1)', [lookup('d1')]);
    expect((await db.query('select 1 from public.push_subscriptions')).rows).toHaveLength(1);
    await as(other, 'select public.delete_push_subscription($1)', [lookup('d1')]);
    expect((await db.query('select 1 from public.push_subscriptions')).rows).toHaveLength(0);

    for (let device = 0; device < 12; device += 1) await subscribe(parishioner, `dispozitiv-${device}`);
    expect((await db.query('select 1 from public.push_subscriptions')).rows).toHaveLength(10);
    await expect(db.query('select * from public.push_subscriptions')).resolves.toBeDefined();
    await expect(as(parishioner, 'select * from public.push_subscriptions')).rejects.toThrow();
  });

  it('chemarea produce un mesaj push trimis doar de preotul care a chemat', async () => {
    const slot = await slotWithBooking();
    await moveToToday(slot);
    await subscribe(parishioner, 'telefon');
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);

    expect(await as(other, 'select * from public.claim_push_messages(10)')).toEqual([]);
    const claimed = await as<{ subscription_id: string; subscription: string; topic: string }>(
      priest, 'select * from public.claim_push_messages(10)',
    );
    expect(claimed).toEqual([{ subscription_id: expect.any(String), subscription: seal('{"endpoint":"telefon"}'), topic: 'chemare' }]);
    expect(await as(priest, 'select * from public.claim_push_messages(10)')).toEqual([]);

    expect(await as(other, 'select public.forget_push_subscriptions($1) as n', [[claimed[0].subscription_id]])).toEqual([{ n: 0 }]);
    expect(await as(priest, 'select public.forget_push_subscriptions($1) as n', [[claimed[0].subscription_id]])).toEqual([{ n: 1 }]);
  });

  it('chemările vechi nu se mai trimit', async () => {
    const slot = await slotWithBooking();
    await moveToToday(slot);
    await subscribe(parishioner, 'telefon');
    await as(priest, 'select public.call_confession_attendee($1, 1)', [slot]);
    await db.query("update public.push_outbox set created_at = now() - interval '11 minutes'");
    expect(await as(priest, 'select * from public.claim_push_messages(10)')).toEqual([]);
  });

  it('anunțul locurilor noi ajunge și la enoriașii fără e-mail, dar cu notificări push', async () => {
    await slotWithBooking();
    await as(priest, 'select public.start_confession_edit($1)', ['alexandru_gherasim']);
    await as(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2)',
      ['alexandru_gherasim', '2027-03-20 10:00:00', '2027-03-20 10:30:00'],
    );
    await as(priest, 'select * from public.confirm_confession_edit($1)', ['alexandru_gherasim']);
    await subscribe(parishioner, 'telefon');

    expect(await as(priest, 'select public.start_confession_places_announcement($1) as n', ['alexandru_gherasim'])).toEqual([{ n: 1 }]);
    expect(await as(priest, 'select notification_kind, recipient_email from public.claim_confession_notifications($1, 10)', ['alexandru_gherasim']))
      .toEqual([{ notification_kind: 'locuri_noi', recipient_email: null }]);
    expect(await as(priest, 'select topic from public.claim_push_messages(10)')).toEqual([{ topic: 'spovedanie' }]);
  });
});

describe('blocarea aplicației', () => {
  it('cheile WebAuthn sunt vizibile și actualizabile doar de titular', async () => {
    const credential = 'Q3JlZGVudGlhbElkMTIzNDU2';
    await as(parishioner, 'select public.register_app_lock_credential($1, $2, 0, $3)', [credential, 'cHVibGljS2V5MTIzNDU2Nzg', ['internal']]);
    await expect(as(other, 'select public.register_app_lock_credential($1, $2, 0, $3)', [credential, 'cHVibGljS2V5MTIzNDU2Nzg', []]))
      .rejects.toThrow();
    await expect(as(parishioner, 'select public.register_app_lock_credential($1, $2, 0, $3)', ['scurt', 'x', []]))
      .rejects.toThrow(/Cheie invalidă/);

    expect(await as(parishioner, 'select credential_id, counter, transports from public.my_app_lock_credentials()'))
      .toEqual([{ credential_id: credential, counter: 0, transports: ['internal'] }]);
    expect(await as(other, 'select * from public.my_app_lock_credentials()')).toEqual([]);

    expect(await as(other, 'select public.touch_app_lock_credential($1, 5) as ok', [credential])).toEqual([{ ok: false }]);
    expect(await as(parishioner, 'select public.touch_app_lock_credential($1, 5) as ok', [credential])).toEqual([{ ok: true }]);
    expect(await as(parishioner, 'select public.touch_app_lock_credential($1, 2) as ok', [credential])).toEqual([{ ok: true }]);
    expect(await as(parishioner, 'select counter from public.my_app_lock_credentials()')).toEqual([{ counter: 5 }]);
  });
});
