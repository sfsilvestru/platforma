import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let admin: string;
let catechist: string;
let parent: string;
let sibling: string;
let child: string;
let teen: string;
let outsider: string;
let family: string;

const as = async <T extends Record<string, unknown> = Record<string, unknown>>(actor: string, sql: string, params: unknown[] = []) =>
  (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;

const subscribe = (profile: string, device: string) =>
  as(profile, 'select public.save_push_subscription($1, $2)', [lookup(device), seal(`{"endpoint":"${device}"}`)]);

async function createProgram(actor: string, title = 'Grupa mică', open = true): Promise<string> {
  const rows = await as<{ id: string }>(actor, 'select public.save_catechesis_program(null, $1, $2, 6, 9, $3, $4) as id', [
    title, seal('Coordonator Test'), 'Descriere', open,
  ]);
  return rows[0].id;
}

async function addMeeting(actor: string, program: string, offset = "interval '2 days'"): Promise<string> {
  const rows = await as<{ id: string }>(actor,
    `select public.save_catechesis_meeting(null, $1, (now() at time zone 'Europe/Bucharest')::date + ${offset} + time '10:00',
       (now() at time zone 'Europe/Bucharest')::date + ${offset} + time '11:30', 'Sala parohială', 'Rugăciunea') as id`,
    [program]);
  return rows[0].id;
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator Cateheza');
  admin = await createUser(db, 'Pr. Administrator Cateheza');
  catechist = await createUser(db, 'Catehet Test');
  parent = await createUser(db, 'Părinte Test');
  sibling = await createUser(db, 'Frate Test');
  child = await createUser(db, 'Copil Test');
  teen = await createUser(db, 'Adolescent Test');
  outsider = await createUser(db, 'Străin Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query("update public.profiles set role = 'preot', is_admin = true where id = $1", [admin]);
  await db.query("insert into public.user_functions (user_id, function_key) values ($1, 'familie.administrare')", [parent]);
  family = (await db.query<{ id: string }>(
    "insert into public.groups (kind, name, owner_id, status) values ('familie', $1, $2, 'aprobat') returning id",
    [seal('Familia Test'), parent],
  )).rows[0].id;
  await db.query(
    `insert into public.group_members (group_id, profile_id, group_kind, consented_at, approved_at)
     values ($1, $2, 'familie', now(), now()), ($1, $3, 'familie', now(), now()), ($1, $4, 'familie', now(), now())`,
    [family, parent, sibling, child],
  );
  await db.query('update public.group_members set is_admin = true where group_id = $1 and profile_id = $2', [family, parent]);
  await as(developer, "select public.set_user_function($1, 'cateheza_copii.gestionare', true)", [catechist]);
});

describe('privilegiul de gestionare a catehezei pentru copii', () => {
  it('nu este implicit pentru administratori și se acordă doar de developer', async () => {
    const adminFunctions = (await as<{ my_functions: string }>(admin, 'select * from public.my_functions()')).map((r) => r.my_functions);
    expect(adminFunctions).not.toContain('cateheza_copii.gestionare');
    expect(adminFunctions).toContain('spovedanie.gestionare');
    await expect(createProgram(admin)).rejects.toThrow(/Neautorizat/);
    await expect(as(admin, "select public.set_user_function($1, 'cateheza_copii.gestionare', true)", [outsider])).rejects.toThrow(/Neautorizat/);
    await as(developer, "select public.set_user_function($1, 'cateheza_copii.gestionare', true)", [admin]);
    expect(await createProgram(admin)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('enoriașul fără privilegiu nu gestionează programe', async () => {
    await expect(createProgram(parent)).rejects.toThrow(/Neautorizat/);
    await expect(as(parent, 'select * from public.catechesis_programs_admin()')).rejects.toThrow(/Neautorizat/);
    await expect(as(parent, 'select * from public.catechesis_programs')).rejects.toThrow();
  });

  it('coordonatorul se salvează doar criptat', async () => {
    await expect(as(catechist, "select public.save_catechesis_program(null, 'Grupa', 'Nume în clar', 6, 9, '', true)"))
      .rejects.toThrow(/invalide/);
  });
});

describe('înscrierea', () => {
  it('administratorul familiei își înscrie copilul, iar enoriașul se înscrie pe sine', async () => {
    const program = await createProgram(catechist);
    const people = await as<{ profile_id: string; group_id: string | null }>(parent,
      'select profile_id, group_id from public.catechesis_enrollable_people()');
    expect(people).toEqual(expect.arrayContaining([
      { profile_id: parent, group_id: null },
      { profile_id: child, group_id: family },
      { profile_id: sibling, group_id: family },
    ]));
    await as(parent, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family]);
    await as(teen, 'select public.enroll_catechesis($1, $2, null)', [program, teen]);
    await expect(as(parent, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family])).rejects.toThrow();
    const list = await as<{ enrolled_count: string }>(outsider, 'select enrolled_count from public.catechesis_programs_list()');
    expect(Number(list[0].enrolled_count)).toBe(2);
  });

  it('nimeni nu înscrie persoane pe care nu le reprezintă', async () => {
    const program = await createProgram(catechist);
    await expect(as(outsider, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family])).rejects.toThrow(/Neautorizat/);
    await expect(as(outsider, 'select public.enroll_catechesis($1, $2, null)', [program, child])).rejects.toThrow(/Neautorizat/);
    await expect(as(sibling, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family])).rejects.toThrow(/Neautorizat/);
  });

  it('programul închis nu mai primește înscrieri', async () => {
    const program = await createProgram(catechist, 'Grupa închisă', false);
    await expect(as(teen, 'select public.enroll_catechesis($1, $2, null)', [program, teen])).rejects.toThrow(/Nu se mai fac/);
  });

  it('grupul vede înscrierea; străinii nu; retragerea o face administratorul grupului sau gestionarul', async () => {
    const program = await createProgram(catechist);
    const enrollment = (await as<{ id: string }>(parent, 'select public.enroll_catechesis($1, $2, $3) as id', [program, child, family]))[0].id;
    for (const viewer of [parent, sibling, child]) {
      expect(await as(viewer, 'select enrollment_id from public.my_catechesis()')).toEqual([{ enrollment_id: enrollment }]);
    }
    expect(await as(outsider, 'select enrollment_id from public.my_catechesis()')).toEqual([]);
    expect(await as(sibling, 'select can_cancel from public.my_catechesis()')).toEqual([{ can_cancel: false }]);
    await expect(as(sibling, 'select public.cancel_catechesis_enrollment($1)', [enrollment])).rejects.toThrow(/Neautorizat/);
    await as(parent, 'select public.cancel_catechesis_enrollment($1)', [enrollment]);
    expect(await as(parent, 'select enrollment_id from public.my_catechesis()')).toEqual([]);
  });
});

describe('întâlnirile și notificările', () => {
  it('ciornele nu se văd; la publicare copilul și grupul primesc câte o notificare', async () => {
    const program = await createProgram(catechist);
    await as(parent, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family]);
    for (const [profile, device] of [[child, 'copil'], [parent, 'parinte'], [sibling, 'frate'], [outsider, 'strain']]) {
      await subscribe(profile, device);
    }
    await addMeeting(catechist, program);
    await addMeeting(catechist, program, "interval '9 days'");
    expect(await as(child, 'select next_starts_at from public.my_catechesis()')).toEqual([{ next_starts_at: null }]);

    const result = await as<{ published: number; recipients: number }>(catechist, 'select * from public.publish_catechesis_meetings($1)', [program]);
    expect(result).toEqual([{ published: 2, recipients: 3 }]);
    const next = await as<{ next_location: string }>(child, 'select next_location from public.my_catechesis()');
    expect(next).toEqual([{ next_location: 'Sala parohială' }]);
    const claimed = await as<{ topic: string }>(catechist, 'select topic from public.claim_push_messages(10)');
    expect(claimed).toHaveLength(3);
    expect(claimed.every((row) => row.topic === 'cateheza')).toBe(true);

    expect(await as(catechist, 'select * from public.publish_catechesis_meetings($1)', [program]))
      .toEqual([{ published: 0, recipients: 0 }]);
  });

  it('membrii pot renunța la notificări: fără alegere de la toți, altfel doar de la cei aleși', async () => {
    const program = await createProgram(catechist);
    await as(parent, 'select public.enroll_catechesis($1, $2, $3)', [program, child, family]);
    await as(parent, 'select public.enroll_catechesis($1, $2, $3)', [program, sibling, family]);
    await subscribe(parent, 'parinte');

    const settings = await as<{ member_id: string; muted: boolean }>(parent, 'select member_id, muted from public.catechesis_notification_settings()');
    expect(settings.map((s) => s.member_id).sort()).toEqual([child, sibling].sort());

    await as(parent, 'select public.set_catechesis_notification_optout(true, $1)', [[]]);
    expect((await as<{ muted: boolean }>(parent, 'select muted from public.catechesis_notification_settings()')).every((s) => s.muted)).toBe(true);
    await addMeeting(catechist, program);
    expect(await as(catechist, 'select recipients from public.publish_catechesis_meetings($1)', [program])).toEqual([{ recipients: 0 }]);

    await as(parent, 'select public.set_catechesis_notification_optout(true, $1)', [[child]]);
    const muted = await as<{ member_id: string; muted: boolean }>(parent, 'select member_id, muted from public.catechesis_notification_settings()');
    expect(muted.find((s) => s.member_id === child)?.muted).toBe(true);
    expect(muted.find((s) => s.member_id === sibling)?.muted).toBe(false);
    await addMeeting(catechist, program, "interval '5 days'");
    expect(await as(catechist, 'select recipients from public.publish_catechesis_meetings($1)', [program])).toEqual([{ recipients: 1 }]);

    await expect(as(parent, 'select public.set_catechesis_notification_optout(true, $1)', [[outsider]])).rejects.toThrow(/invalid/);
    await as(parent, 'select public.set_catechesis_notification_optout(false, null)');
    expect((await as<{ muted: boolean }>(parent, 'select muted from public.catechesis_notification_settings()')).some((s) => s.muted)).toBe(false);
  });

  it('exportul datelor include înscrierile', async () => {
    const program = await createProgram(catechist);
    await as(teen, 'select public.enroll_catechesis($1, $2, null)', [program, teen]);
    const rows = await as<{ data: { cateheza_copii: { program: string }[] } }>(teen, 'select public.personal_data_export($1) as data', [teen]);
    expect(rows[0].data.cateheza_copii).toEqual([expect.objectContaining({ program: 'Grupa mică', inscriere: 'personală' })]);
  });
});
