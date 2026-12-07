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
const sealOptional = (value: string | null) => (value === null ? null : seal(value));

const createProfile = (
  actor: string,
  name: string,
  role = 'enorias',
  email: string | null = null,
  phone: string | null = null,
  [lastName, firstName]: [string | null, string | null] = [null, null],
  withoutAccess = false,
) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ profile_id: string; account_id: string }>(
      'select * from public.create_profile($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [...sealed(name), sealOptional(lastName), sealOptional(firstName), ...sealed(email), ...sealed(phone), role, withoutAccess],
    )).rows[0],
  );

const enroll = (
  actor: string,
  email: string,
  name: string | null = null,
  role = 'enorias',
  extra: { lastName?: string; firstName?: string; phone?: string } = {},
) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ profile_id: string; account_id: string }>(
      'select * from public.create_enrollment($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        seal(email), lookup(email), ...sealed(name), sealOptional(extra.lastName ?? null), sealOptional(extra.firstName ?? null),
        ...sealed(extra.phone ?? null), role,
      ],
    )).rows[0],
  );

const send = (actor: string, profileId: string, hash = HASH) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ invitation_id: string; email: string; expires_at: Date }>(
      'select * from public.send_enrollment_invitation($1, $2, 7)', [profileId, hash],
    )).rows[0],
  );

const invite = async (actor: string, email: string, hash = HASH, role = 'enorias') => {
  const enrollment = await enroll(actor, email, null, role);
  return { ...enrollment, ...(await send(actor, enrollment.profile_id, hash)) };
};

interface ListRow { profile_id: string | null; email: string | null; pending: boolean; suspended: boolean; expires_at: Date | null }

/** Lista de administrare, restrânsă la rândurile cu e-mail (utilizatorii din `beforeEach` nu au). */
const list = async (actor: string) =>
  (await listAll(actor)).filter((row) => row.email !== null).map(({ profile_id, email, pending, suspended, expires_at }) =>
    ({ profile_id, email, pending, suspended, expires_at }));

const listAll = (actor: string) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<ListRow & { can_manage: boolean; account_id: string | null }>(
      'select * from public.managed_users_list()',
    )).rows,
  );

const suspend = (actor: string, profileId: string, value = true) =>
  asUser(db, actor, (tx) => tx.query('select public.set_account_suspended($1, $2)', [profileId, value]));

const remove = (actor: string, profileId: string) =>
  asUser(db, actor, async (tx) =>
    (await tx.query<{ id: string | null }>('select public.delete_managed_account($1) as id', [profileId])).rows[0].id,
  );

const accept = (hash: string, name: string, phone: string | null = null, names: [string, string] = ['Popescu', 'Maria']) =>
  asServer(db, async (tx) =>
    (await tx.query<{ id: string }>(
      'select public.accept_invitation($1, $2, $3, $4, $5, $6, $7) as id',
      [hash, ...sealed(name), seal(names[0]), seal(names[1]), ...sealed(phone)],
    )).rows[0].id,
  );

const logActions = async () =>
  (await db.query<{ action: string; actor_id: string | null; target_id: string }>(
    'select action, actor_id, target_id from public.user_admin_log order by id',
  )).rows;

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

  it('creează profil fără acces fără cont tehnic', async () => {
    const created = await createProfile(developer, 'Utilizator Orfan', 'enorias', null, null, [null, null], true);
    const row = (await db.query<{ auth_user_id: string | null; is_active: boolean }>(
      'select auth_user_id, is_active from public.profiles where id = $1', [created.profile_id],
    )).rows[0];
    expect(row).toEqual({ auth_user_id: null, is_active: true });
  });

  it('refuză datele personale necriptate sau fără index', async () => {
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile('Ion Clar', $1, null, null, null, null, null, null, 'enorias', false)`, [lookup('Ion Clar')]),
    )).rejects.toThrow(/necriptate/);
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile($1, null, null, null, null, null, null, null, 'enorias', false)`, [seal('Ion')]),
    )).rejects.toThrow(/necriptate/);
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile($1, $2, null, null, $3, null, null, null, 'enorias', false)`, [seal('Ion'), lookup('Ion'), seal('ion@example.test')]),
    )).rejects.toThrow(/necriptate/);
    await expect(asUser(db, developer, (tx) =>
      tx.query(`select * from public.create_profile($1, $2, 'Popescu', null, null, null, null, null, 'enorias', false)`, [seal('Ion'), lookup('Ion')]),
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
    await expect(asUser(db, null, (tx) => tx.query(`select * from public.create_profile('X', 'y', null, null, null, null, null, null, 'enorias', false)`))).rejects.toThrow();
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

describe('înrolare', () => {
  it('adăugarea rezervă ID-ul într-un profil inactiv; numele este opțional', async () => {
    const { profile_id, account_id } = await enroll(developer, 'rezervat@example.test');
    expect(Number(account_id)).toBeGreaterThan(100000);
    const { rows } = await db.query('select display_name, is_active, enrollment_pending, enrolled_by, auth_user_id from public.profiles where id = $1', [profile_id]);
    expect(rows[0]).toEqual({ display_name: null, is_active: false, enrollment_pending: true, enrolled_by: developer, auth_user_id: null });
    expect(await list(developer)).toEqual([
      { profile_id, email: seal('rezervat@example.test'), pending: true, suspended: false, expires_at: null },
    ]);

    const named = await enroll(developer, 'cu-nume@example.test', 'Nume Propus');
    const status = await send(developer, named.profile_id);
    const [pending] = await asServer(db, async (tx) => (await tx.query('select profile_id, display_name from public.invitation_status($1)', [HASH])).rows);
    expect(pending).toEqual({ profile_id: named.profile_id, display_name: seal('Nume Propus') });
    expect(status.email).toBe(seal('cu-nume@example.test'));
  });

  it('la acceptare profilul rezervat devine activ, cu numele ales de invitat', async () => {
    const { profile_id } = await invite(developer, 'nou@example.test');
    expect(await accept(HASH, 'Invitat Nou', '+40700000004')).toBe(profile_id);
    const { rows } = await db.query('select email, display_name, phone, is_active, enrollment_pending from public.profiles where id = $1', [profile_id]);
    expect(rows[0]).toEqual({
      email: seal('nou@example.test'), display_name: seal('Invitat Nou'), phone: seal('+40700000004'), is_active: true, enrollment_pending: false,
    });
    await expect(accept(HASH, 'Altcineva')).rejects.toThrow(/expirată/);
    expect((await list(developer))[0]).toMatchObject({ pending: false });
  });

  it('retrimiterea invalidează linkul anterior', async () => {
    const { profile_id } = await invite(developer, 'dublu@example.test', 'c'.repeat(64));
    await send(developer, profile_id, 'd'.repeat(64));
    expect(await asServer(db, async (tx) => (await tx.query('select * from public.invitation_status($1)', ['c'.repeat(64)])).rows)).toEqual([]);
    expect(await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', ['d'.repeat(64)])).rows)).toHaveLength(1);
  });

  it('respinge e-mailuri existente, e-mail lipsă și actori fără drept; doar developerul înrolează preoți', async () => {
    await db.query('update public.profiles set email = $2, email_lookup = $3 where id = $1', [enorias, seal('existent@example.test'), lookup('existent@example.test')]);
    await expect(enroll(developer, 'existent@example.test')).rejects.toThrow();
    await expect(asUser(db, developer, (tx) => tx.query(`select * from public.create_enrollment(null, null, null, null, null, null, null, null, 'enorias')`))).rejects.toThrow(/necriptate/);
    await expect(enroll(moderator, 'oricine@example.test')).rejects.toThrow(/Neautorizat/);
    await db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'utilizatori.invitare')`, [enorias]);
    await expect(enroll(enorias, 'preot@example.test', null, 'preot')).rejects.toThrow(/Neautorizat/);
  });

  it('suspendarea blochează acceptarea și trimiterea; reactivarea le permite din nou', async () => {
    const { profile_id } = await invite(developer, 'suspendat@example.test');
    await suspend(developer, profile_id);
    await expect(accept(HASH, 'Suspendat')).rejects.toThrow();
    await expect(send(developer, profile_id, 'e'.repeat(64))).rejects.toThrow(/invalidă/);
    expect((await list(developer))[0]).toMatchObject({ suspended: true, expires_at: null });

    await suspend(developer, profile_id, false);
    await send(developer, profile_id, 'e'.repeat(64));
    expect(await accept('e'.repeat(64), 'Reactivat')).toBe(profile_id);
  });

  it('un cont activ suspendat pierde accesul imediat', async () => {
    const myProfile = () => asUser(db, enorias, async (tx) => (await tx.query('select id from public.my_profile()')).rows);
    await suspend(developer, enorias);
    expect(await myProfile()).toEqual([]);
    await suspend(developer, enorias, false);
    expect(await myProfile()).toEqual([{ id: enorias }]);
  });

  it('înrolarea neacceptată și contul activat se pot șterge, iar ID-ul nu se refolosește', async () => {
    const first = await invite(developer, 'sters@example.test');
    expect(await remove(developer, first.profile_id)).toBeNull();
    expect((await db.query('select id from public.invitations where profile_id = $1', [first.profile_id])).rows).toEqual([]);
    const second = await enroll(developer, 'sters@example.test');
    expect(Number(second.account_id)).toBeGreaterThan(Number(first.account_id));

    await send(developer, second.profile_id, '5'.repeat(64));
    await accept('5'.repeat(64), 'Activat Deja');
    await db.query('with u as (insert into auth.users default values returning id) update public.profiles set auth_user_id = (select id from u) where id = $1', [second.profile_id]);
    expect(await remove(developer, second.profile_id)).toEqual(expect.any(String));
    expect((await db.query('select id from public.profiles where id = $1', [second.profile_id])).rows).toEqual([]);
    expect((await logActions()).filter((row) => row.target_id === second.profile_id).map((row) => row.action))
      .toEqual(['inrolare', 'invitatie', 'acceptare', 'stergere']);
  });

  it('cine are drept de creare (fără a fi developer) vede doar enoriașii și îi gestionează', async () => {
    const priest = await createUser(db, 'Pr. Invitator');
    const admin = await createUser(db, 'Pr. Administrator');
    await db.query(`update public.profiles set role = 'preot' where id = any($1::uuid[])`, [[priest, admin]]);
    await db.query('update public.profiles set is_admin = true where id = $1', [admin]);
    await db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'utilizatori.invitare')`, [priest]);
    const fromDeveloper = await invite(developer, 'dev@example.test', 'f'.repeat(64));
    const fromPriest = await invite(priest, 'preot@example.test', '1'.repeat(64));

    const visible = await listAll(priest);
    expect(visible.map((row) => row.profile_id)).toEqual(expect.arrayContaining([fromDeveloper.profile_id, fromPriest.profile_id, enorias, moderator]));
    expect(visible.map((row) => row.profile_id)).not.toContain(developer);
    expect(visible.map((row) => row.profile_id)).not.toContain(admin);
    expect(visible.find((row) => row.profile_id === fromDeveloper.profile_id)?.can_manage).toBe(true);
    expect((await listAll(developer)).map((row) => row.profile_id)).toContain(admin);

    await suspend(priest, fromDeveloper.profile_id);
    await send(developer, fromPriest.profile_id, '6'.repeat(64));
    await expect(suspend(priest, admin)).rejects.toThrow(/Neautorizat/);
    await expect(remove(priest, admin)).rejects.toThrow(/Neautorizat/);
    await expect(remove(priest, developer)).rejects.toThrow(/Neautorizat/);
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.managed_users_list()'))).rejects.toThrow(/Neautorizat/);
    expect(await remove(moderator, enorias)).toEqual(expect.any(String));
    await db.query(`delete from public.user_functions where user_id = $1`, [moderator]);
    await expect(listAll(moderator)).rejects.toThrow(/Neautorizat/);
    await expect(remove(moderator, fromPriest.profile_id)).rejects.toThrow(/Neautorizat/);
  });

  it('invitațiile vechi (fără profil rezervat) apar în listă și se pot accepta sau anula', async () => {
    await db.query(
      `insert into public.invitations (email, email_lookup, token_hash, invited_by, expires_at) values ($1, $2, $3, $4, now() + interval '1 day')`,
      [seal('vechi@example.test'), lookup('vechi@example.test'), HASH, developer],
    );
    expect(await list(developer)).toEqual([{ profile_id: null, email: seal('vechi@example.test'), pending: true, suspended: false, expires_at: expect.any(Date) }]);
    const profileId = await accept(HASH, 'Reluare');
    await asServer(db, (tx) => tx.query('select public.rollback_invitation_acceptance($1)', [profileId]));
    expect(await asServer(db, async (tx) => (await tx.query('select email from public.invitation_status($1)', [HASH])).rows))
      .toEqual([{ email: seal('vechi@example.test') }]);
  });
});

describe('invitații', () => {
  it('invitația precompletează numele și telefonul; acceptarea cere numele de familie și prenumele', async () => {
    const { profile_id } = await enroll(developer, 'precompletat@example.test', 'Ana P.', 'enorias', {
      lastName: 'Popescu', firstName: 'Ana', phone: '+40700000011',
    });
    await send(developer, profile_id);
    const [status] = await asServer(db, async (tx) =>
      (await tx.query('select display_name, last_name, first_name, phone from public.invitation_status($1)', [HASH])).rows);
    expect(status).toEqual({ display_name: seal('Ana P.'), last_name: seal('Popescu'), first_name: seal('Ana'), phone: seal('+40700000011') });

    await expect(asServer(db, (tx) =>
      tx.query('select public.accept_invitation($1, $2, $3, null, $4, null, null)', [HASH, ...sealed('Ana P.'), seal('Ana')]),
    )).rejects.toThrow(/necriptate/);
    await accept(HASH, 'Ana Pop', '+40700000011', ['Popescu-Ionescu', 'Ana Maria']);
    const { rows } = await db.query<{ invitation_accepted_at: Date | null }>('select display_name, last_name, first_name, invitation_accepted_at from public.profiles where id = $1', [profile_id]);
    expect(rows[0]).toMatchObject({ display_name: seal('Ana Pop'), last_name: seal('Popescu-Ionescu'), first_name: seal('Ana Maria') });
    expect(rows[0].invitation_accepted_at).toBeInstanceOf(Date);
  });

  it('invitațiile expirate sau revocate nu mai pot fi acceptate', async () => {
    const { invitation_id } = await invite(developer, 'expira@example.test');
    await db.query(`update public.invitations set expires_at = now() - interval '1 minute' where id = $1`, [invitation_id]);
    await expect(accept(HASH, 'Expirat')).rejects.toThrow();

    const second = await invite(developer, 'revocat@example.test', 'e'.repeat(64));
    await asUser(db, developer, (tx) => tx.query('select public.revoke_invitation($1)', [second.invitation_id]));
    await expect(accept('e'.repeat(64), 'Revocat')).rejects.toThrow();
  });

  it('tabelul invitațiilor este vizibil doar cu funcția, fără hash-ul tokenului', async () => {
    await invite(developer, 'lista@example.test');
    const visible = await asUser(db, developer, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(visible).toEqual([{ email: seal('lista@example.test') }]);
    await expect(asUser(db, developer, (tx) => tx.query('select token_hash from public.invitations'))).rejects.toThrow();
    await expect(asUser(db, developer, (tx) => tx.query('select email_lookup from public.invitations'))).rejects.toThrow();
    const hidden = await asUser(db, enorias, async (tx) => (await tx.query('select email from public.invitations')).rows);
    expect(hidden).toEqual([]);
  });

  it('invitațiile închise de peste 30 de zile sunt șterse la următoarea trimitere', async () => {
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
        tx.query('select public.accept_invitation($1, $2, $3, $4, $5, null, null)', [HASH, seal('Hacker'), lookup('Hacker'), seal('H'), seal('H')]),
      )).rejects.toThrow();
    }
  });
});

describe('invitația pentru conturile create cu parolă', () => {
  const linkAuth = (profileId: string) =>
    db.query('with u as (insert into auth.users default values returning id) update public.profiles set auth_user_id = (select id from u) where id = $1', [profileId]);
  const target = (actor: string, profileId: string) =>
    asUser(db, actor, async (tx) => (await tx.query('select * from public.account_notice_target($1)', [profileId])).rows);

  it('se trimite doar pentru conturi active cu e-mail și acces propriu și se consemnează', async () => {
    const created = await createProfile(developer, 'Cu Parola', 'enorias', 'cu-parola@example.test');
    await expect(target(developer, created.profile_id)).rejects.toThrow(/invalidă/);
    await linkAuth(created.profile_id);
    expect(await target(developer, created.profile_id)).toEqual([
      { email: seal('cu-parola@example.test'), display_name: seal('Cu Parola'), account_id: created.account_id },
    ]);
    await asUser(db, developer, (tx) => tx.query('select public.record_account_notice($1)', [created.profile_id]));
    expect((await listAll(developer)).find((row) => row.profile_id === created.profile_id)).toMatchObject({ pending: false });
    expect((await db.query<{ account_notice_sent_at: Date | null }>('select account_notice_sent_at from public.profiles where id = $1', [created.profile_id])).rows[0].account_notice_sent_at)
      .toBeInstanceOf(Date);

    const withoutEmail = await createProfile(developer, 'Fara Email');
    await linkAuth(withoutEmail.profile_id);
    await expect(target(developer, withoutEmail.profile_id)).rejects.toThrow(/invalidă/);
    const pending = await enroll(developer, 'in-asteptare@example.test');
    await expect(target(developer, pending.profile_id)).rejects.toThrow(/invalidă/);
    // Moderatorul are doar crearea manuală, nu și invitarea.
    await expect(target(moderator, created.profile_id)).rejects.toThrow(/Neautorizat/);
    expect((await logActions()).map((row) => row.action)).toEqual(['creare', 'anunt', 'creare', 'inrolare']);
  });
});

describe('jurnalul administrării utilizatorilor', () => {
  it('modificarea datelor unui enoriaș din listă; non-developerul nu poate modifica preoți', async () => {
    const priest = await createUser(db, 'Pr. Modificat');
    await db.query(`update public.profiles set role = 'preot' where id = $1`, [priest]);
    const update = (actor: string, target: string, name: string, phone: string | null) => asUser(db, actor, (tx) => tx.query(
      'select public.managed_update_profile($1, $2, $3, $4, $5, null, null, $6, $7)',
      [target, ...sealed(name), seal('Popescu'), seal('Ion'), ...sealed(phone)],
    ));
    await update(moderator, enorias, 'Enoriaș Modificat', '+40722000111');
    const row = (await db.query<{ display_name: string; phone_lookup: string; last_name: string }>(
      'select display_name, phone_lookup, last_name from public.profiles where id = $1', [enorias],
    )).rows[0];
    expect(row).toEqual({ display_name: seal('Enoriaș Modificat'), phone_lookup: lookup('+40722000111'), last_name: seal('Popescu') });
    await expect(update(moderator, priest, 'Pr. Alt Nume', null)).rejects.toThrow(/Neautorizat/);
    await expect(update(moderator, moderator, 'Eu Însumi', null)).rejects.toThrow(/invalid/);
    await expect(update(moderator, enorias, 'Dezvoltator', null)).rejects.toThrow();
    await update(developer, priest, 'Pr. Alt Nume', null);
    expect((await asUser(db, developer, async (tx) => (await tx.query<{ action: string }>(
      'select action from public.developer_user_admin_log_list(10) where target_account_id is not null',
    )).rows)).map((entry) => entry.action)).toContain('modificare');
  });

  it('enoriașul își șterge contul: inactiv 30 de zile, numele rămâne rezervat, developerul îl reactivează sau îl șterge', async () => {
    await asUser(db, enorias, (tx) => tx.query('select public.delete_own_account($1)', [enorias]));
    expect((await db.query<{ is_active: boolean }>('select is_active from public.profiles where id = $1', [enorias])).rows)
      .toEqual([{ is_active: false }]);
    await expect(createProfile(moderator, 'Enoriaș Test')).rejects.toThrow();
    expect((await listAll(moderator)).map((row) => row.profile_id)).not.toContain(enorias);
    await expect(asUser(db, moderator, (tx) => tx.query('select * from public.developer_deleted_accounts()'))).rejects.toThrow(/Neautorizat/);
    expect((await asUser(db, developer, async (tx) => (await tx.query<{ profile_id: string }>(
      'select profile_id from public.developer_deleted_accounts()',
    )).rows))).toEqual([{ profile_id: enorias }]);

    await asUser(db, developer, (tx) => tx.query('select public.developer_reactivate_account($1)', [enorias]));
    expect((await db.query<{ is_active: boolean }>('select is_active from public.profiles where id = $1', [enorias])).rows)
      .toEqual([{ is_active: true }]);

    await asUser(db, enorias, (tx) => tx.query('select public.delete_own_account($1)', [enorias]));
    await db.query(`update public.profiles set self_deleted_at = now() - interval '31 days' where id = $1`, [enorias]);
    const purged = await asServer(db, async (tx) => (await tx.query<{ auth_user_id: string }>(
      'select * from public.purge_self_deleted_accounts(10)',
    )).rows);
    expect(purged).toHaveLength(1);
    expect((await db.query('select 1 from public.profiles where id = $1', [enorias])).rows).toEqual([]);
    await expect(asUser(db, moderator, (tx) => tx.query('select public.delete_own_account($1)', [developer])))
      .rejects.toThrow(/Neautorizat/);
  });

  it('developerul gestionează accesul global la grupuri și șterge doar intrările selectate din jurnal', async () => {
    await asUser(db, developer, (tx) => tx.query(
      "select public.set_user_function($1, 'grupuri.gestionare', true)", [enorias],
    ));
    expect(await asUser(db, developer, async (tx) => (await tx.query<{ profile_id: string }>(
      'select * from public.developer_group_access_list()',
    )).rows)).toEqual([{ profile_id: enorias }]);
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.developer_group_access_list()')))
      .rejects.toThrow(/Neautorizat/);

    const assignedManager = await createUser(db, 'Administrator Grup Test');
    await asUser(db, developer, (tx) => tx.query(
      "select public.set_user_function($1, 'grupuri.gestionare', true)", [assignedManager],
    ));
    const priests = await asUser(db, assignedManager, async (tx) => (await tx.query<{ priest_key: string }>(
      'select priest_key from public.group_management_priest_assignments()',
    )).rows);
    expect(priests.length).toBeGreaterThan(0);
    const slot = (await db.query<{ id: string }>(
      `insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count)
       values ('alexandru_gherasim', '2027-02-01 10:00', '2027-02-01 10:30', 1) returning id`,
    )).rows[0].id;
    await db.query('insert into public.confession_bookings (slot_id, profile_id, seat_number) values ($1, $2, 1)', [slot, enorias]);
    await asUser(db, assignedManager, (tx) => tx.query(
      "select public.group_management_set_priest($1, 'adrian_argintariu')", [enorias],
    ));
    expect((await db.query<{ confession_priest_key: string }>(
      'select confession_priest_key from public.profiles where id = $1', [enorias],
    )).rows[0].confession_priest_key).toBe('adrian_argintariu');
    expect((await db.query('select id from public.confession_bookings where profile_id = $1', [enorias])).rows).toEqual([]);

    const created = await createProfile(moderator, 'Jurnal Selectat');
    const entry = (await asUser(db, developer, async (tx) => (await tx.query<{ id: number }>(
      'select id from public.developer_user_admin_log_list(100) where target_account_id = $1', [created.account_id],
    )).rows[0])).id;
    await expect(asUser(db, moderator, (tx) => tx.query(
      'select public.developer_user_admin_log_delete(array[$1]::bigint[])', [entry],
    ))).rejects.toThrow(/Neautorizat/);
    expect(await asUser(db, developer, async (tx) => (await tx.query<{ count: number }>(
      'select public.developer_user_admin_log_delete(array[$1]::bigint[]) as count', [entry],
    )).rows)).toEqual([{ count: 1 }]);
    expect((await db.query('select id from public.user_admin_log where id = $1', [entry])).rows).toEqual([]);
  });

  it('consemnează cine a creat, suspendat și șters; este vizibil developerului și administratorilor', async () => {
    const created = await createProfile(moderator, 'Jurnal Test');
    await suspend(moderator, created.profile_id);
    await suspend(moderator, created.profile_id, false);
    await remove(moderator, created.profile_id);

    const entries = await asUser(db, developer, async (tx) => (await tx.query<{
      action: string; actor_account_id: string; target_account_id: string; target_display_name: string | null;
    }>('select action, actor_account_id, target_account_id, target_display_name from public.user_admin_log_list(10)')).rows);
    const [{ account_id: moderatorAccount }] = (await db.query<{ account_id: string }>('select account_id from public.profiles where id = $1', [moderator])).rows;
    expect(entries.map((row) => row.action)).toEqual(['stergere', 'reactivare', 'suspendare', 'creare']);
    expect(entries.every((row) => row.actor_account_id === moderatorAccount && row.target_account_id === created.account_id)).toBe(true);
    expect(entries[0].target_display_name).toBeNull();

    await expect(asUser(db, moderator, (tx) => tx.query('select * from public.user_admin_log_list(10)'))).rejects.toThrow(/Neautorizat/);
    await expect(asUser(db, enorias, (tx) => tx.query('select * from public.user_admin_log'))).rejects.toThrow();
  });

  it('profilul eliminat după eșecul creării contului tehnic nu rămâne în jurnal', async () => {
    const created = await createProfile(developer, 'Esuat');
    await asServer(db, (tx) => tx.query('select public.discard_unlinked_profile($1)', [created.profile_id]));
    expect(await logActions()).toEqual([]);
  });
});

describe('datele personale din profil', () => {
  const params = (name: string, last: string, first: string, email: string | null = null, phone: string | null = null) =>
    [...sealed(name), seal(last), seal(first), ...sealed(email), ...sealed(phone)];
  const updateOwn = (actor: string, values: unknown[]) =>
    asUser(db, actor, (tx) => tx.query('select public.update_my_personal_data($1, $2, $3, $4, $5, $6, $7, $8)', values));
  const updateIdentity = (profileId: string, values: unknown[]) =>
    asServer(db, (tx) => tx.query('select public.update_profile_identity($1, $2, $3, $4, $5, $6, $7, $8, $9)', [profileId, ...values]));

  it('titularul își modifică numele, dar identificatorii doar prin server', async () => {
    await updateOwn(enorias, params('enoriaș test', 'Ionescu', 'Ion'));
    const { rows } = await db.query('select display_name, last_name, first_name from public.profiles where id = $1', [enorias]);
    expect(rows[0]).toEqual({ display_name: seal('enoriaș test'), last_name: seal('Ionescu'), first_name: seal('Ion') });

    await expect(updateOwn(enorias, params('Alt Nume', 'Ionescu', 'Ion'))).rejects.toThrow(/parola/);
    await expect(updateOwn(enorias, params('Enoriaș Test', 'Ionescu', 'Ion', 'nou@example.test'))).rejects.toThrow(/parola/);
    await expect(updateOwn(enorias, ['x', null, 'y', 'z', null, null, null, null])).rejects.toThrow();
    await expect(asUser(db, enorias, (tx) =>
      tx.query('select public.update_profile_identity($1, $2, $3, $4, $5, null, null, null, null)', [enorias, ...sealed('Alt Nume'), seal('A'), seal('B')]),
    )).rejects.toThrow();

    await updateIdentity(enorias, params('Alt Nume', 'Ionescu', 'Ion', 'nou@example.test', '+40700000021'));
    const { rows: updated } = await db.query('select display_name_lookup, email_lookup, phone from public.profiles where id = $1', [enorias]);
    expect(updated[0]).toEqual({ display_name_lookup: lookup('Alt Nume'), email_lookup: lookup('nou@example.test'), phone: seal('+40700000021') });
  });

  it('server: refuză duplicatele și schimbarea numelui developerului principal', async () => {
    await expect(updateIdentity(enorias, params('Moderator Test', 'A', 'B'))).rejects.toThrow();
    await db.query('update public.profiles set is_env_developer = true where id = $1', [developer]);
    await expect(updateIdentity(developer, params('Alt Developer', 'A', 'B'))).rejects.toThrow(/developerului/);
    await updateIdentity(developer, params('Dezvoltator', 'Dev', 'Principal', 'dev@example.test'));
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
