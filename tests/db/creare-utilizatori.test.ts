import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser } from './harness';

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

const createProfile = (actor: string, name: string, role = 'enorias', email: string | null = null, phone: string | null = null) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ profile_id: string; account_id: string }>('select * from public.create_profile($1, $2, $3, $4)', [name, email, phone, role])).rows[0],
  );

const invite = (actor: string, email: string, hash = HASH, role = 'enorias') =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ invitation_id: string }>('select * from public.create_invitation($1, $2, $3, 7)', [email, hash, role])).rows[0],
  );

describe('creare manuală', () => {
  it('developerul creează profiluri cu orice rol, cu ID de cont nou', async () => {
    const created = await createProfile(developer, 'Pr. Nou', 'preot', 'Preot@Example.test', '+40700000002');
    const { rows } = await db.query('select role, email, phone, auth_user_id from public.profiles where id = $1', [created.profile_id]);
    expect(rows[0]).toEqual({ role: 'preot', email: 'preot@example.test', phone: '+40700000002', auth_user_id: null });
    expect(Number(created.account_id)).toBeGreaterThan(100000);
  });

  it('moderatorul cu funcția creează doar enoriași', async () => {
    expect((await createProfile(moderator, 'Enoriaș Nou')).profile_id).toBeTruthy();
    await expect(createProfile(moderator, 'Alt Preot', 'preot')).rejects.toThrow(/Neautorizat/);
  });

  it('fără funcție nu se pot crea profiluri', async () => {
    await expect(createProfile(enorias, 'Cineva Nou')).rejects.toThrow(/Neautorizat/);
    await expect(asUser(db, null, (tx) => tx.query(`select * from public.create_profile('X Y', null, null, 'enorias')`))).rejects.toThrow();
  });

  it('respinge duplicate de nume, e-mail sau telefon', async () => {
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
    await invite(developer, 'Nou@Example.test');
    const status = await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', [HASH])).rows);
    expect(status).toEqual([{ email: 'nou@example.test' }]);

    const profileId = await asServer(db, async (tx) =>
      (await tx.query<{ id: string }>(`select public.accept_invitation($1, 'Invitat Nou', '+40700000004') as id`, [HASH])).rows[0].id,
    );
    const { rows } = await db.query('select email, role, display_name from public.profiles where id = $1', [profileId]);
    expect(rows[0]).toEqual({ email: 'nou@example.test', role: 'enorias', display_name: 'Invitat Nou' });
    await expect(asServer(db, (tx) => tx.query(`select public.accept_invitation($1, 'Altcineva', null)`, [HASH]))).rejects.toThrow(/expirată/);
  });

  it('o invitație nouă o revocă pe cea veche pentru aceeași adresă', async () => {
    await invite(developer, 'dublu@example.test', 'c'.repeat(64));
    await invite(developer, 'dublu@example.test', 'd'.repeat(64));
    const old = await asServer(db, async (tx) => (await tx.query('select * from public.invitation_status($1)', ['c'.repeat(64)])).rows);
    expect(old).toEqual([]);
  });

  it('respinge invitații pentru e-mailuri existente și fără drept', async () => {
    await db.query(`update public.profiles set email = 'existent@example.test' where id = $1`, [enorias]);
    await expect(invite(developer, 'existent@example.test')).rejects.toThrow();
    await expect(invite(moderator, 'oricine@example.test')).rejects.toThrow(/Neautorizat/);
  });

  it('invitațiile expirate sau revocate nu mai pot fi acceptate', async () => {
    const { invitation_id } = await invite(developer, 'expira@example.test');
    await db.query(`update public.invitations set expires_at = now() - interval '1 minute' where id = $1`, [invitation_id]);
    await expect(asServer(db, (tx) => tx.query(`select public.accept_invitation($1, 'Expirat', null)`, [HASH]))).rejects.toThrow();

    const second = await invite(developer, 'revocat@example.test', 'e'.repeat(64));
    await asUser(db, developer, (tx) => tx.query('select public.revoke_invitation($1)', [second.invitation_id]));
    await expect(asServer(db, (tx) => tx.query(`select public.accept_invitation($1, 'Revocat', null)`, ['e'.repeat(64)]))).rejects.toThrow();
  });

  it('acceptarea anulată redeschide invitația', async () => {
    await invite(developer, 'reluare@example.test');
    const profileId = await asServer(db, async (tx) =>
      (await tx.query<{ id: string }>(`select public.accept_invitation($1, 'Reluare', null) as id`, [HASH])).rows[0].id,
    );
    await asServer(db, (tx) => tx.query('select public.rollback_invitation_acceptance($1)', [profileId]));
    const status = await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', [HASH])).rows);
    expect(status).toEqual([{ email: 'reluare@example.test' }]);
  });

  it('lista invitațiilor este vizibilă doar cu funcția, fără hash-ul tokenului', async () => {
    await invite(developer, 'lista@example.test');
    const visible = await asUser(db, developer, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(visible).toEqual([{ email: 'lista@example.test' }]);
    await expect(asUser(db, developer, (tx) => tx.query('select token_hash from public.invitations'))).rejects.toThrow();
    const hidden = await asUser(db, enorias, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(hidden).toEqual([]);
  });

  it('funcțiile de acceptare sunt doar pentru server', async () => {
    await invite(developer, 'server@example.test');
    for (const actor of [null, enorias, developer]) {
      await expect(asUser(db, actor, (tx) => tx.query('select * from public.invitation_status($1)', [HASH]))).rejects.toThrow();
      await expect(asUser(db, actor, (tx) => tx.query(`select public.accept_invitation($1, 'Hacker', null)`, [HASH]))).rejects.toThrow();
    }
  });
});
