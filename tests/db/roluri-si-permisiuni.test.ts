import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser } from './harness';

let db: PGlite;
let developer: string;
let preot: string;
let admin: string;
let enorias: string;
let altEnorias: string;

async function myFunctions(userId: string): Promise<string[]> {
  return asUser(db, userId, async (tx) =>
    (await tx.query<{ my_functions: string }>('select * from public.my_functions()')).rows.map((r) => r.my_functions),
  );
}

async function grant(actor: string, target: string, key: string, granted = true) {
  return asUser(db, actor, (tx) => tx.query('select public.set_user_function($1, $2, $3)', [target, key, granted]));
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  preot = await createUser(db, 'Pr. Test Unu');
  admin = await createUser(db, 'Pr. Test Doi');
  enorias = await createUser(db, 'Enoriaș Unu');
  altEnorias = await createUser(db, 'Enoriaș Doi');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`update public.profiles set role = 'preot' where id = any($1::uuid[])`, [[preot, admin]]);
  await db.query('update public.profiles set is_admin = true where id = $1', [admin]);
});

describe('profiluri', () => {
  it('profilul nou are rolul implicit enoriaș și un ID de cont secvențial', async () => {
    const id = await createUser(db, 'Nou Venit');
    const { rows } = await db.query<{ role: string; is_admin: boolean; is_developer: boolean; account_id: number }>(
      'select role, is_admin, is_developer, account_id from public.profiles where id = $1',
      [id],
    );
    expect(rows[0]).toMatchObject({ role: 'enorias', is_admin: false, is_developer: false });
    expect(Number(rows[0].account_id)).toBe(100006);
  });

  it('ID-ul contului nu poate fi modificat sau ales', async () => {
    await expect(db.query('update public.profiles set account_id = 5 where id = $1', [enorias])).rejects.toThrow();
    await expect(
      db.query('update public.profiles set account_id = default where id = $1', [enorias]),
    ).rejects.toThrow(/nu poate fi modificat/);
    await expect(
      db.query(`insert into public.profiles (display_name, account_id) values ('Alt Nume', 123)`),
    ).rejects.toThrow();
  });

  it('un profil fără cont de autentificare nu are acces', async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.profiles (display_name) values ('Fără Cont') returning id`,
    );
    expect(await myFunctions(rows[0].id)).toEqual([]);
  });

  it('respinge nume vizuale duplicate, indiferent de majuscule (indexul HMAC)', async () => {
    await expect(createUser(db, 'enoriaș unu')).rejects.toThrow();
  });

  it('nu permite titlul de administrator pentru enoriași', async () => {
    await expect(db.query('update public.profiles set is_admin = true where id = $1', [enorias])).rejects.toThrow();
  });

  it('anonimul nu vede nimic, enoriașul vede doar propriul profil', async () => {
    await expect(asUser(db, null, (tx) => tx.query('select * from public.profiles'))).rejects.toThrow();
    const rows = await asUser(db, enorias, async (tx) => (await tx.query('select id from public.profiles')).rows);
    expect(rows).toEqual([{ id: enorias }]);
  });

  it('developerul și administratorul văd toate profilurile', async () => {
    for (const actor of [developer, admin]) {
      const rows = await asUser(db, actor, async (tx) => (await tx.query('select id from public.profiles')).rows);
      expect(rows).toHaveLength(5);
    }
  });

  it('clienții nu pot modifica direct profilurile', async () => {
    await expect(
      asUser(db, enorias, (tx) => tx.query('update public.profiles set is_developer = true where id = $1', [enorias])),
    ).rejects.toThrow();
  });
});

describe('evaluarea funcțiilor', () => {
  it('enoriașul are doar funcțiile de bază', async () => {
    expect(await myFunctions(enorias)).toEqual([
      'abonamente.vizualizare',
      'avizier.vizualizare',
      'cateheza_adulti.vizualizare',
      'cateheza_copii.vizualizare',
      'corespondenta.mesaje',
      'grupuri_sociale.solicitare',
      'pomelnic.trimitere',
      'spovedanie.programare',
    ]);
  });

  it('administratorul are implicit moderare și administrare, dar nu dezvoltare', async () => {
    const functions = await myFunctions(admin);
    expect(functions).toContain('program.editare');
    expect(functions).toContain('privilegii.delegare_moderare');
    expect(functions).not.toContain('dezvoltator.panou');
  });

  it('developerul are toate funcțiile, inclusiv cele dezactivate', async () => {
    await asUser(db, developer, (tx) => tx.query(`select public.set_function_enabled('program.editare', false)`));
    const functions = await myFunctions(developer);
    expect(functions).toContain('dezvoltator.panou');
    expect(functions).toContain('program.editare');
  });

  it('o funcție dezactivată nu mai este disponibilă altor utilizatori', async () => {
    await asUser(db, developer, (tx) => tx.query(`select public.set_function_enabled('avizier.vizualizare', false)`));
    expect(await myFunctions(enorias)).not.toContain('avizier.vizualizare');
  });

  it('un cont inactiv nu are nicio funcție', async () => {
    await db.query('update public.profiles set is_active = false where id = $1', [enorias]);
    expect(await myFunctions(enorias)).toEqual([]);
  });
});

describe('acordarea funcțiilor', () => {
  it('developerul acordă și retrage funcții', async () => {
    await grant(developer, enorias, 'program.editare');
    expect(await myFunctions(enorias)).toContain('program.editare');
    await grant(developer, enorias, 'program.editare', false);
    expect(await myFunctions(enorias)).not.toContain('program.editare');
  });

  it('administratorul deleagă moderare doar enoriașilor', async () => {
    await grant(admin, enorias, 'spovedanie.gestionare');
    expect(await myFunctions(enorias)).toContain('spovedanie.gestionare');
    await expect(grant(admin, preot, 'spovedanie.gestionare')).rejects.toThrow(/Neautorizat/);
    await expect(grant(admin, enorias, 'utilizatori.invitare')).rejects.toThrow(/Neautorizat/);
  });

  it('preotul fără titlu de administrator și moderatorii nu pot delega', async () => {
    await expect(grant(preot, enorias, 'program.editare')).rejects.toThrow(/Neautorizat/);
    await grant(developer, enorias, 'program.editare');
    await expect(grant(enorias, altEnorias, 'program.editare')).rejects.toThrow(/Neautorizat/);
  });

  it('funcțiile de bază și de dezvoltare nu pot fi acordate explicit', async () => {
    await expect(grant(developer, enorias, 'avizier.vizualizare')).rejects.toThrow();
    await expect(grant(developer, enorias, 'dezvoltator.panou')).rejects.toThrow();
    await expect(
      db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'dezvoltator.panou')`, [enorias]),
    ).rejects.toThrow();
  });

  it('doar developerul schimbă rolul, titlul de administrator și starea funcțiilor', async () => {
    await expect(
      asUser(db, admin, (tx) => tx.query(`select public.set_user_access($1, 'preot', true)`, [preot])),
    ).rejects.toThrow(/Neautorizat/);
    await expect(
      asUser(db, admin, (tx) => tx.query(`select public.set_function_enabled('program.editare', false)`)),
    ).rejects.toThrow(/Neautorizat/);
    await asUser(db, developer, (tx) => tx.query(`select public.set_user_access($1, 'preot', true)`, [preot]));
    expect(await myFunctions(preot)).toContain('privilegii.delegare_moderare');
    await expect(
      asUser(db, developer, (tx) => tx.query(`select public.set_user_access($1, 'enorias', true)`, [enorias])),
    ).rejects.toThrow(/administrator/);
  });

  it('my_profile întoarce doar profilul curent', async () => {
    const rows = await asUser(db, enorias, async (tx) => (await tx.query('select id, display_name from public.my_profile()')).rows);
    expect(rows).toEqual([{ id: enorias, display_name: 'Enoriaș Unu' }]);
    expect(await asUser(db, null, async (tx) => tx.query('select * from public.my_profile()').catch(() => null))).toBeNull();
  });

  it('anonimul nu poate apela operațiile', async () => {
    await expect(
      asUser(db, null, (tx) => tx.query(`select public.set_user_function($1, 'program.editare', true)`, [enorias])),
    ).rejects.toThrow();
  });
});
