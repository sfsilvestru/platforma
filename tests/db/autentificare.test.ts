import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let enorias: string;
const KEY = 'a'.repeat(64);

const resolve = (kind: string, value: string) =>
  asServer(db, async (tx) => (await tx.query<{ id: string | null }>('select public.resolve_login($1, $2) as id', [kind, value])).rows[0].id);

const fail = () =>
  asServer(db, async (tx) =>
    (await tx.query<{ until: Date | null }>('select public.login_guard_register_failure($1, 5, 600, 600) as until', [KEY])).rows[0].until,
  );

const status = () =>
  asServer(db, async (tx) => (await tx.query<{ until: Date | null }>('select public.login_guard_status($1) as until', [KEY])).rows[0].until);

beforeEach(async () => {
  db = await createTestDatabase();
  enorias = await createUser(db, 'Enoriaș Test');
  await db.query(
    'update public.profiles set email = $2, email_lookup = $3, phone = $4, phone_lookup = $5 where id = $1',
    [enorias, seal('enorias@example.test'), lookup('enorias@example.test'), seal('+40700000001'), lookup('+40700000001')],
  );
});

const ensureDeveloper = (name: string) =>
  asServer(db, async (tx) =>
    (await tx.query<{ profile_id: string; auth_user_id: string | null }>('select * from public.ensure_env_developer($1, $2)', [seal(name), lookup(name)])).rows[0],
  );

describe('resolve_login', () => {
  it('găsește profilul după ID de cont, e-mail, telefon sau nume vizual', async () => {
    const { rows } = await db.query<{ account_id: string }>('select account_id::text from public.profiles where id = $1', [enorias]);
    expect(await resolve('account_id', rows[0].account_id)).toBe(enorias);
    expect(await resolve('email', lookup('Enorias@Example.test'))).toBe(enorias);
    expect(await resolve('phone', lookup('+40700000001'))).toBe(enorias);
    expect(await resolve('name', lookup('  enoriaș   test '))).toBe(enorias);
    expect(await resolve('name', lookup('Altcineva'))).toBeNull();
    // Valoarea în clar nu mai identifică un cont: baza de date compară doar indexul HMAC.
    expect(await resolve('email', 'enorias@example.test')).toBeNull();
    expect(await resolve('necunoscut', 'x')).toBeNull();
  });

  it('ignoră conturile inactive și contul developer din variabile', async () => {
    await db.query('update public.profiles set is_active = false where id = $1', [enorias]);
    expect(await resolve('name', lookup('Enoriaș Test'))).toBeNull();
    await ensureDeveloper('Dev Test');
    expect(await resolve('name', lookup('Dev Test'))).toBeNull();
  });

  it('nu poate fi apelată de clienți', async () => {
    for (const actor of [null, enorias]) {
      await expect(asUser(db, actor, (tx) => tx.query(`select public.resolve_login('name', 'Enoriaș Test')`))).rejects.toThrow();
    }
  });
});

describe('developer din variabile', () => {
  it('creează un singur profil developer, idempotent, și îl redenumește', async () => {
    const first = await ensureDeveloper('Dev Test');
    expect(first.auth_user_id).toBeNull();
    const again = await ensureDeveloper('Dev Nou');
    expect(again.profile_id).toBe(first.profile_id);
    const { rows } = await db.query('select display_name, display_name_lookup, is_developer from public.profiles where is_env_developer');
    expect(rows).toEqual([{ display_name: seal('Dev Nou'), display_name_lookup: lookup('Dev Nou'), is_developer: true }]);
  });

  it('refuză numele necriptat', async () => {
    await expect(asServer(db, (tx) => tx.query('select * from public.ensure_env_developer($1, $2)', ['Dev Test', lookup('Dev Test')]))).rejects.toThrow();
  });

  it('leagă contul tehnic o singură dată', async () => {
    const { profile_id } = await ensureDeveloper('Dev Test');
    const [{ id: authA }] = (await db.query<{ id: string }>('insert into auth.users default values returning id')).rows;
    const [{ id: authB }] = (await db.query<{ id: string }>('insert into auth.users default values returning id')).rows;
    await asServer(db, (tx) => tx.query('select public.link_auth_user($1, $2)', [profile_id, authA]));
    await asServer(db, (tx) => tx.query('select public.link_auth_user($1, $2)', [profile_id, authA]));
    await expect(asServer(db, (tx) => tx.query('select public.link_auth_user($1, $2)', [profile_id, authB]))).rejects.toThrow();
  });

  it('nu poate fi apelat de clienți', async () => {
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.ensure_env_developer($1, $2)', [seal('X Y'), lookup('X Y')]))).rejects.toThrow();
  });
});

describe('blocare după încercări eșuate', () => {
  it('blochează după 5 eșecuri în fereastră și se resetează la succes', async () => {
    for (let i = 0; i < 4; i += 1) expect(await fail()).toBeNull();
    expect(await status()).toBeNull();
    const until = await fail();
    expect(until).toBeInstanceOf(Date);
    expect(await status()).toEqual(until);
    expect(await fail()).toEqual(until);
    await asServer(db, (tx) => tx.query('select public.login_guard_reset($1)', [KEY]));
    expect(await status()).toBeNull();
  });

  it('eșecurile vechi ies din fereastră, iar blocarea expiră', async () => {
    for (let i = 0; i < 4; i += 1) await fail();
    await db.query(`update public.login_guard set window_started_at = now() - interval '11 minutes'`);
    expect(await fail()).toBeNull();

    for (let i = 0; i < 4; i += 1) await fail();
    expect(await status()).not.toBeNull();
    await db.query(`update public.login_guard set banned_until = now() - interval '1 second'`);
    expect(await status()).toBeNull();
    expect(await fail()).toBeNull();
  });

  it('tabelul și funcțiile nu sunt accesibile clienților', async () => {
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.login_guard'))).rejects.toThrow();
    await expect(asUser(db, null, (tx) => tx.query('select public.login_guard_reset($1)', [KEY]))).rejects.toThrow();
  });
});
