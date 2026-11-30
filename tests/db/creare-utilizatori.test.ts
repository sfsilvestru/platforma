import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let moderator: string;
let enorias: string;
const HASH = 'b'.repeat(64);

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  moderator = await createUser(db, 'Moderator Test');
  enorias = await createUser(db, 'Enoriaș Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'utilizatori.creare_manuala')`, [moderator]);
});

const sealed = (value: string | null) => (value === null ? [null, null] : [seal(value), lookup(value)]);

const createProfile = (actor: string, name: string, role = 'enorias', email: string | null = null, phone: string | null = null) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ profile_id: string; account_id: string }>(
      'select * from public.create_profile($1, $2, $3, $4, $5, $6, $7)',
      [...sealed(name), ...sealed(email), ...sealed(phone), role],
    )).rows[0],
  );

const invite = (actor: string, email: string, hash = HASH, role = 'enorias') =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ invitation_id: string }>('select * from public.create_invitation($1, $2, $3, $4, 7)', [seal(email), lookup(email), hash, role])).rows[0],
  );

const accept = (hash: string, name: string, phone: string | null = null) =>
  asServer(db, async (tx) =>
    (await tx.query<{ id: string }>('select public.accept_invitation($1, $2, $3, $4, $5) as id', [hash, ...sealed(name), ...sealed(phone)])).rows[0].id,
  );

describe('creare manuală', () => {
  it('developerul creează profiluri cu orice rol, cu ID de cont nou și date criptate', async () => {
    const created = await createProfile(developer, 'Pr. Nou', 'preot', 'preot@example.test', '+40700000002');
    const { rows } = await db.query('select role, display_name, email, phone, email_lookup, auth_user_id from public.profiles where id = $1', [created.profile_id]);
    expect(rows[0]).toEqual({
      role: 'preot',
      display_name: seal('Pr. Nou'),
      email: seal('preot@example.test'),
      phone: seal('+40700000002'),
      email_lookup: lookup('preot@example.test'),
      auth_user_id: null,
    });
    expect(Number(created.account_id)).toBeGreaterThan(100000);
  });

  it('refuză datele personale necriptate sau fără index', async () => {
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile('Ion Clar', $1, null, null, null, null, 'enorias')`, [lookup('Ion Clar')]),
    )).rejects.toThrow(/necriptate/);
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile($1, null, null, null, null, null, 'enorias')`, [seal('Ion')]),
    )).rejects.toThrow(/necriptate/);
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile($1, $2, $3, null, null, null, 'enorias')`, [seal('Ion'), lookup('Ion'), seal('ion@example.test')]),
    )).rejects.toThrow(/necriptate/);
  });

  it('oprește crearea până la criptarea datelor existente', async () => {
    await db.query(`insert into public.profiles (display_name) values ('Cont Vechi')`);
    await expect(createProfile(developer, 'Cont Nou')).rejects.toThrow(/criptate/);
  });

  it('moderatorul cu funcția creează doar enoriași', async () => {
    expect((await createProfile(moderator, 'Enoriaș Nou')).profile_id).toBeTruthy();
    await expect(createProfile(moderator, 'Alt Preot', 'preot')).rejects.toThrow(/Neautorizat/);
  });

  it('fără funcție nu se pot crea profiluri', async () => {
    await expect(createProfile(enorias, 'Cineva Nou')).rejects.toThrow(/Neautorizat/);
    await expect(asUser(db, null, (tx) => tx.query(`select * from public.create_profile('X', 'y', null, null, null, null, 'enorias')`))).rejects.toThrow();
  });

  it('respinge duplicate de nume, e-mail sau telefon (după indexul HMAC)', async () => {
    await createProfile(developer, 'Unic', 'enorias', 'unic@example.test', '+40700000003');
    await expect(createProfile(developer, 'unic')).rejects.toThrow();
    await expect(createProfile(developer, 'Altul', 'enorias', 'UNIC@example.test')).rejects.toThrow();
    await expect(createProfile(developer, 'Altul 2', 'enorias', null, '+40700000003')).rejects.toThrow();
  });

  it('serverul poate elimina doar profiluri noi fără cont tehnic', async () => {
    const created = await createProfile(developer, 'De Șters');
    await asServer(db, (tx) => tx.query('select public.discard_unlinked_profile($1)', [created.profile_id]));
    await asServer(db, (tx) => tx.query('select public.discard_unlinked_profile($1)', [enorias]));
    const { rows } = await db.query('select id from public.profiles where id = any($1::uuid[])', [[created.profile_id, enorias]]);
    expect(rows).toEqual([{ id: enorias }]);
    await expect(asUser(db, developer, (tx) => tx.query('select public.discard_unlinked_profile($1)', [enorias]))).rejects.toThrow();
  });
});

describe('invitații', () => {
  it('developerul invită, iar invitatul acceptă o singură dată', async () => {
    await invite(developer, 'nou@example.test');
    const status = await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', [HASH])).rows);
    expect(status).toEqual([{ email: seal('nou@example.test') }]);

    const profileId = await accept(HASH, 'Invitat Nou', '+40700000004');
    const { rows } = await db.query('select email, email_lookup, role, display_name from public.profiles where id = $1', [profileId]);
    expect(rows[0]).toEqual({
      email: seal('nou@example.test'),
      email_lookup: lookup('nou@example.test'),
      role: 'enorias',
      display_name: seal('Invitat Nou'),
    });
    await expect(accept(HASH, 'Altcineva')).rejects.toThrow(/expirată/);
  });

  it('o invitație nouă o revocă pe cea veche pentru aceeași adresă', async () => {
    await invite(developer, 'dublu@example.test', 'c'.repeat(64));
    await invite(developer, 'Dublu@example.test', 'd'.repeat(64));
    const old = await asServer(db, async (tx) => (await tx.query('select * from public.invitation_status($1)', ['c'.repeat(64)])).rows);
    expect(old).toEqual([]);
  });

  it('respinge invitații pentru e-mailuri existente și fără drept', async () => {
    await db.query('update public.profiles set email = $2, email_lookup = $3 where id = $1', [enorias, seal('existent@example.test'), lookup('existent@example.test')]);
    await expect(invite(developer, 'existent@example.test')).rejects.toThrow();
    await expect(invite(moderator, 'oricine@example.test')).rejects.toThrow(/Neautorizat/);
  });

  it('invitațiile expirate sau revocate nu mai pot fi acceptate', async () => {
    const { invitation_id } = await invite(developer, 'expira@example.test');
    await db.query(`update public.invitations set expires_at = now() - interval '1 minute' where id = $1`, [invitation_id]);
    await expect(accept(HASH, 'Expirat')).rejects.toThrow();

    const second = await invite(developer, 'revocat@example.test', 'e'.repeat(64));
    await asUser(db, developer, (tx) => tx.query('select public.revoke_invitation($1)', [second.invitation_id]));
    await expect(accept('e'.repeat(64), 'Revocat')).rejects.toThrow();
  });

  it('acceptarea anulată redeschide invitația', async () => {
    await invite(developer, 'reluare@example.test');
    const profileId = await accept(HASH, 'Reluare');
    await asServer(db, (tx) => tx.query('select public.rollback_invitation_acceptance($1)', [profileId]));
    const status = await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', [HASH])).rows);
    expect(status).toEqual([{ email: seal('reluare@example.test') }]);
  });

  it('lista invitațiilor este vizibilă doar cu funcția, fără hash-ul tokenului', async () => {
    await invite(developer, 'lista@example.test');
    const visible = await asUser(db, developer, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(visible).toEqual([{ email: seal('lista@example.test') }]);
    await expect(asUser(db, developer, (tx) => tx.query('select token_hash from public.invitations'))).rejects.toThrow();
    await expect(asUser(db, developer, (tx) => tx.query('select email_lookup from public.invitations'))).rejects.toThrow();
    const hidden = await asUser(db, enorias, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(hidden).toEqual([]);
  });

  it('cine invită fără să fie administrator vede și anulează doar invitațiile proprii', async () => {
    const priest = await createUser(db, 'Pr. Invitator');
    await db.query(`update public.profiles set role = 'preot' where id = $1`, [priest]);
    await db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'utilizatori.invitare')`, [priest]);
    const fromDeveloper = await invite(developer, 'dev@example.test', 'f'.repeat(64));
    await invite(priest, 'preot@example.test', '1'.repeat(64));

    const seen = await asUser(db, priest, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(seen).toEqual([{ email: seal('preot@example.test') }]);
    await asUser(db, priest, (tx) => tx.query('select public.revoke_invitation($1)', [fromDeveloper.invitation_id]));
    const stillOpen = await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', ['f'.repeat(64)])).rows);
    expect(stillOpen).toHaveLength(1);
    const all = await asUser(db, developer, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(all).toHaveLength(2);
  });

  it('invitațiile închise de peste 30 de zile sunt șterse la următoarea invitație', async () => {
    const { invitation_id } = await invite(developer, 'veche@example.test', '2'.repeat(64));
    await db.query(`update public.invitations set expires_at = now() - interval '31 days' where id = $1`, [invitation_id]);
    await invite(developer, 'noua@example.test', '3'.repeat(64));
    const { rows } = await db.query('select id from public.invitations where id = $1', [invitation_id]);
    expect(rows).toEqual([]);
  });

  it('funcțiile de acceptare sunt doar pentru server', async () => {
    await invite(developer, 'server@example.test');
    for (const actor of [null, enorias, developer]) {
      await expect(asUser(db, actor, (tx) => tx.query('select * from public.invitation_status($1)', [HASH]))).rejects.toThrow();
      await expect(asUser(db, actor, (tx) =>
        tx.query('select public.accept_invitation($1, $2, $3, null, null)', [HASH, seal('Hacker'), lookup('Hacker')]),
      )).rejects.toThrow();
    }
  });
});

describe('criptarea datelor existente', () => {
  it('developerul primește rândurile necriptate și le înlocuiește cu valori criptate', async () => {
    const legacy = (await db.query<{ id: string }>(`insert into public.profiles (display_name, email) values ('Vechi Ion', 'vechi@example.test') returning id`)).rows[0].id;
    await db.query(`insert into public.invitations (email, token_hash, expires_at) values ('inv@example.test', $1, now() + interval '1 day')`, ['4'.repeat(64)]);

    const rows = await asUser(db, developer, async (tx) => (await tx.query<{ source: string; id: string; display_name: string | null; email: string | null }>(
      'select source, id, display_name, email from public.personal_data_legacy_rows(50)',
    )).rows);
    expect(rows.map((row) => [row.source, row.display_name, row.email])).toEqual([
      ['profil', 'Vechi Ion', 'vechi@example.test'],
      ['invitatie', null, 'inv@example.test'],
    ]);
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.personal_data_legacy_rows(50)'))).rejects.toThrow(/Neautorizat/);

    await asUser(db, developer, (tx) => tx.query('select public.seal_legacy_profile($1, $2, $3, $4, $5, null, null)', [
      legacy, seal('Vechi Ion'), lookup('Vechi Ion'), seal('vechi@example.test'), lookup('vechi@example.test'),
    ]));
    const invitation = rows.find((row) => row.source === 'invitatie');
    await asUser(db, developer, (tx) => tx.query('select public.seal_legacy_invitation($1, $2, $3)', [
      invitation?.id, seal('inv@example.test'), lookup('inv@example.test'),
    ]));
    expect((await asUser(db, developer, async (tx) => (await tx.query('select * from public.personal_data_legacy_rows(50)')).rows))).toEqual([]);
    expect((await createProfile(developer, 'După Criptare')).profile_id).toBeTruthy();
  });

  it('nu permite ștergerea unui câmp prin criptare', async () => {
    const legacy = (await db.query<{ id: string }>(`insert into public.profiles (display_name, phone) values ('Cu Telefon', '+40700000009') returning id`)).rows[0].id;
    await expect(asUser(db, developer, (tx) => tx.query('select public.seal_legacy_profile($1, $2, $3, null, null, null, null)', [
      legacy, seal('Cu Telefon'), lookup('Cu Telefon'),
    ]))).rejects.toThrow(/invalide/);
  });
});
