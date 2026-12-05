import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDatabase, createUser } from './harness';

let db: PGlite;
let parishioner: string;

beforeEach(async () => {
  db = await createTestDatabase();
  parishioner = await createUser(db, 'Enoriaș Live');
});

// În Supabase, `realtime.send` publică mesajul pe canal; aici doar îl reține.
async function fakeRealtime() {
  await db.exec(`
    create schema realtime;
    create table realtime.sent (topic text, event text, private boolean);
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
    returns void language sql as $$ insert into realtime.sent values (topic, event, private) $$;
  `);
}

async function sent() {
  return (await db.query<{ topic: string; event: string; private: boolean }>('select topic, event, private from realtime.sent')).rows;
}

async function insertSlot(day: string) {
  return (await db.query<{ id: string }>(
    `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count)
     values ('alexandru_gherasim', $1::timestamp, $1::timestamp + interval '30 minutes', 2) returning id`,
    [`${day} 10:00:00`],
  )).rows[0].id;
}

describe('semnale live (Realtime)', () => {
  it('modificările programului funcționează și fără Realtime', async () => {
    await expect(insertSlot('2027-04-01')).resolves.toBeTruthy();
  });

  it('trimite un singur semnal privat, fără date, pe canalul preotului, la fiecare tranzacție', async () => {
    await fakeRealtime();
    const slot = await insertSlot('2027-04-01');
    expect(await sent()).toEqual([{ topic: 'spovedanie:alexandru_gherasim', event: 'schimbare', private: true }]);

    await db.transaction(async (tx) => {
      await tx.query("update public.confession_slots set seat_count = 3 where priest_key = 'alexandru_gherasim'");
      await tx.query('insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 1)', [slot, parishioner]);
    });
    expect(await sent()).toHaveLength(2);

    await db.query('delete from public.confession_bookings where slot_id = $1', [slot]);
    expect((await sent()).at(-1)).toEqual({ topic: 'spovedanie:alexandru_gherasim', event: 'schimbare', private: true });
    expect(await sent()).toHaveLength(3);
  });

  it('permite ascultarea doar canalelor din tokenul emis de platformă', async () => {
    const allowed = async (topic: string, claims: unknown) =>
      (await db.query<{ ok: boolean }>('select public.realtime_topic_allowed($1, $2::jsonb) as ok', [topic, JSON.stringify(claims)])).rows[0].ok;
    const claims = { iss: 'platforma-sfantul-silvestru', role: 'anon', canale: ['spovedanie:alexandru_gherasim'] };
    expect(await allowed('spovedanie:alexandru_gherasim', claims)).toBe(true);
    expect(await allowed('spovedanie:alt_preot', claims)).toBe(false);
    expect(await allowed('spovedanie:alexandru_gherasim', { ...claims, iss: 'supabase' })).toBe(false);
    expect(await allowed('spovedanie:alexandru_gherasim', { ...claims, role: 'authenticated' })).toBe(false);
    expect(await allowed('spovedanie:alexandru_gherasim', { ...claims, canale: 'spovedanie:alexandru_gherasim' })).toBe(false);
    expect(await allowed('spovedanie:alexandru_gherasim', null)).toBe(false);
  });
});
