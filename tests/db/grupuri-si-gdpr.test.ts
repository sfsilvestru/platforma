import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let admin: string;
let priest: string;
let familyAdmin: string;
let relative: string;
let stranger: string;

async function as<T extends Record<string, unknown> = Record<string, unknown>>(actor: string, sql: string, params: unknown[] = []) {
  return (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;
}

async function accountId(profile: string): Promise<string> {
  return (await db.query<{ account_id: string }>('select account_id::text from public.profiles where id = $1', [profile])).rows[0].account_id;
}

const grantFunction = (profile: string, key: string) =>
  db.query('insert into public.user_functions (user_id, function_key) values ($1, $2)', [profile, key]);

async function createFamily(owner = familyAdmin, _quota = 0) {
  const name = `Familia ${owner}`;
  return (await as<{ id: string }>(owner, 'select public.create_family_group($1, $2) as id', [seal(name), lookup(name)]))[0].id;
}

async function createMember(owner: string, group: string, name: string) {
  return (await as<{ profile_id: string }>(owner,
    'select * from public.create_group_member($1, $2, $3, null, null, null, null, true)', [group, seal(name), lookup(name)],
  ))[0].profile_id;
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  admin = await createUser(db, 'Pr. Administrator');
  priest = await createUser(db, 'Pr. Paroh');
  familyAdmin = await createUser(db, 'Cap Familie');
  relative = await createUser(db, 'Rudă Test');
  stranger = await createUser(db, 'Străin Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`update public.profiles set role = 'preot', is_admin = true where id = $1`, [admin]);
  await db.query(`update public.profiles set role = 'preot' where id = $1`, [priest]);
  await grantFunction(familyAdmin, 'familie.administrare');
});

describe('dreptul de administrare a familiei', () => {
  it('îl acordă doar developerul, doar enoriașilor; delegarea generală de moderare nu ajunge', async () => {
    await expect(as(admin, `select public.set_user_function($1, 'familie.administrare', true)`, [relative])).rejects.toThrow(/Neautorizat/);
    await grantFunction(stranger, 'privilegii.delegare_moderare');
    await expect(as(stranger, `select public.set_user_function($1, 'familie.administrare', true)`, [relative])).rejects.toThrow(/Neautorizat/);
    await expect(as(developer, `select public.set_user_function($1, 'familie.administrare', true)`, [priest])).rejects.toThrow(/enoriașii/);
    await as(developer, `select public.set_user_function($1, 'familie.administrare', true)`, [relative]);
    expect(await as(relative, `select public.has_function('familie.administrare') as ok`)).toEqual([{ ok: true }]);
  });

  it('funcțiile vechi fără interfață nu mai există', async () => {
    expect((await db.query(
      `select key from public.app_functions where key in ('familie.acordare', 'grupuri.aprobare', 'utilizatori.stergere')`,
    )).rows).toEqual([]);
  });
});

describe('grup de tip familie', () => {
  it('membrul existent intră doar după acord, iar o persoană are o singură familie', async () => {
    const family = await createFamily(familyAdmin);
    await expect(createFamily()).rejects.toThrow(/deja/);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    expect((await as<{ member_state: string }>(relative, 'select member_state from public.my_groups()'))).toEqual([{ member_state: 'acord' }]);

    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.set_group_schedule_delegation($1, $2, true)', [family, familyAdmin]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: true }]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);

    await grantFunction(stranger, 'familie.administrare');
    const other = await createFamily(stranger);
    await expect(as(stranger, 'select public.invite_existing_to_group($1, $2)', [other, await accountId(relative)])).rejects.toThrow();
  });

  it('membrul poate refuza sau părăsi familia; plecarea ultimului administrator șterge grupul', async () => {
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, false)', [family]);
    expect(await as(relative, 'select * from public.my_groups()')).toEqual([]);

    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.leave_group($1)', [family]);
    await as(familyAdmin, 'select public.leave_group($1)', [family]);
    expect((await db.query('select id from public.groups where id = $1', [family])).rows).toEqual([]);
  });

  it('administratorul poate crea orice număr de membri fără cotă', async () => {
    const family = await createFamily();
    const child = await createMember(familyAdmin, family, 'Copil Unu');
    const second = await createMember(familyAdmin, family, 'Copil Doi');
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [child])).toEqual([{ ok: true }]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [second])).toEqual([{ ok: true }]);
    const members = await as<{ display_name: string; has_own_access: boolean; created_by_group: boolean }>(familyAdmin,
      'select display_name, has_own_access, created_by_group from public.group_members_list($1)', [family]);
    expect(members).toEqual([
      { display_name: 'Cap Familie', has_own_access: true, created_by_group: false },
      { display_name: seal('Copil Unu'), has_own_access: false, created_by_group: true },
      { display_name: seal('Copil Doi'), has_own_access: false, created_by_group: true },
    ]);
    await as(familyAdmin, 'select public.remove_group_member($1, $2)', [family, child]);
  });

  it('invitațiile existente consumă cotă, iar administratorul secundar poate gestiona grupul', async () => {
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(familyAdmin, 'select public.set_group_member_admin($1, $2, true)', [family, relative]);

    expect(await as(familyAdmin, 'select public.create_group_member($1, $2, $3, null, null, null, null, true)', [
      family, seal('Copil Doi'), lookup('Copil Doi'),
    ])).toHaveLength(1);
    await as(relative, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(stranger)]);
    expect(await as<{ is_owner: boolean }>(relative, 'select is_owner from public.my_groups() where group_id = $1', [family]))
      .toEqual([{ is_owner: true }]);
    const [exported] = await as<{ data: { grupuri: { administrator_grup: boolean }[] } }>(
      relative, 'select public.personal_data_export($1) as data', [relative],
    );
    expect(exported.data.grupuri).toEqual([expect.objectContaining({ administrator_grup: true })]);
    await as(relative, 'select public.set_group_member_admin($1, $2, false)', [family, relative]);
    await as(familyAdmin, 'select public.set_group_member_admin($1, $2, false)', [family, familyAdmin]);
    expect((await db.query('select 1 from public.groups where id = $1', [family])).rows).toEqual([]);
  });

  it('invită enoriași existenți după nume vizual, e-mail sau telefon exact', async () => {
    const emailMember = await createUser(db, 'Invitat E-mail');
    const phoneMember = await createUser(db, 'Invitat Telefon');
    await db.query('update public.profiles set email = $2, email_lookup = $3 where id = $1', [
      emailMember, seal('invitat@example.test'), lookup('invitat@example.test'),
    ]);
    await db.query('update public.profiles set phone = $2, phone_lookup = $3 where id = $1', [
      phoneMember, seal('+40722123456'), lookup('+40722123456'),
    ]);
    const family = await createFamily(familyAdmin);

    await as(familyAdmin, 'select public.invite_existing_to_group_by_lookup($1, $2, $3)', [family, 'display_name', lookup('Rudă Test')]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.set_group_schedule_delegation($1, $2, true)', [family, familyAdmin]);
    await as(familyAdmin, 'select public.invite_existing_to_group_by_lookup($1, $2, $3)', [family, 'email', lookup('invitat@example.test')]);
    await as(emailMember, 'select public.respond_group_invitation($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group_by_lookup($1, $2, $3)', [family, 'phone', lookup('+40722123456')]);
    await as(phoneMember, 'select public.respond_group_invitation($1, true)', [family]);

    expect((await as<{ profile_id: string }>(familyAdmin, 'select profile_id from public.group_members_list($1)', [family]))
      .map((row) => row.profile_id).sort()).toEqual([familyAdmin, relative, emailMember, phoneMember].sort());
    await expect(as(familyAdmin, 'select public.invite_existing_to_group_by_lookup($1, $2, $3)', [family, 'email', lookup('absent@example.test')]))
      .rejects.toThrow(/inexistent sau ambiguu/);
  });

  it('păstrează familia și transferă creatorul la ștergerea unui administrator care are succesor', async () => {
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(familyAdmin, 'select public.set_group_member_admin($1, $2, true)', [family, relative]);
    await as(familyAdmin, 'select public.delete_own_account($1)', [familyAdmin]);
    await db.query(`update public.profiles set self_deleted_at = now() - interval '31 days' where id = $1`, [familyAdmin]);

    await asServer(db, (tx) => tx.query('select * from public.purge_self_deleted_accounts(10)'));
    expect((await db.query<{ owner_id: string }>('select owner_id from public.groups where id = $1', [family])).rows)
      .toEqual([{ owner_id: relative }]);
    expect(await as<{ group_id: string; is_owner: boolean }>(
      relative, 'select group_id, is_owner from public.my_groups() where group_id = $1', [family],
    )).toEqual([{ group_id: family, is_owner: true }]);
    await as(relative, 'select public.set_group_member_admin($1, $2, true)', [family, relative]);
  });

  it('fără dreptul de administrare, familia nu mai poate fi gestionată și nu se mai reprezintă', async () => {
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.set_group_schedule_delegation($1, $2, true)', [family, familyAdmin]);
    await db.query(`delete from public.user_functions where user_id = $1 and function_key = 'familie.administrare'`, [familyAdmin]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    await expect(as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(stranger)]))
      .rejects.toThrow(/Neautorizat/);
  });

  it('refuză numele de grup necriptat și creatorii fără drept', async () => {
    await expect(as(familyAdmin, `select public.create_family_group('Familia Clar', $1)`, [lookup('Familia Clar')])).rejects.toThrow(/invalidă/);
    await expect(as(relative, 'select public.create_family_group($1, $2)', [seal('Familia'), lookup('Familia')])).rejects.toThrow(/Neautorizat/);
  });

  it('numele familiilor și grupurilor sunt unice în platformă', async () => {
    await as(familyAdmin, 'select public.create_family_group($1, $2)', [seal('Familia Unică'), lookup('Familia Unică')]);
    await expect(as(stranger, 'select public.request_social_group($1, $2)', [seal('familia unică'), lookup('familia unică')]))
      .rejects.toThrow(/Există deja/);
    await expect(as(stranger, 'select public.request_family_group($1, $2)', [seal('Familia Unică'), lookup('Familia Unică')]))
      .rejects.toThrow(/Există deja/);
    await expect(as(developer, 'select public.group_management_create_group($1, $2, $3)', ['social', seal('Familia Unică'), lookup('Familia Unică')]))
      .rejects.toThrow(/Există deja/);

    // Redenumirea: administratorul grupului sau managerul, fără aprobare, tot cu nume unic.
    const family = (await as<{ id: string }>(familyAdmin, 'select group_id as id from public.my_groups()'))[0].id;
    const social = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, $2) as id', [seal('Vecinii'), lookup('Vecinii')]))[0].id;
    await expect(as(relative, 'select public.rename_group($1, $2, $3)', [family, seal('Alt Nume'), lookup('Alt Nume')])).rejects.toThrow(/Neautorizat/);
    await expect(as(familyAdmin, 'select public.rename_group($1, $2, $3)', [family, seal('Vecinii'), lookup('Vecinii')])).rejects.toThrow(/Există deja/);
    await as(familyAdmin, 'select public.rename_group($1, $2, $3)', [family, seal('familia unică'), lookup('familia unică')]);
    await as(familyAdmin, 'select public.rename_group($1, $2, $3)', [family, seal('Familia Nouă'), lookup('Familia Nouă')]);
    await as(developer, 'select public.group_management_rename_group($1, $2, $3)', [social, seal('Vecinii Buni'), lookup('Vecinii Buni')]);
    expect((await db.query<{ name: string }>('select name from public.groups where id = $1', [social])).rows)
      .toEqual([{ name: seal('Vecinii Buni') }]);
  });
});

describe('grup social', () => {
  it('grupul se aprobă de manager; membrul existent intră după acordul lui, fără altă aprobare', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, $2) as id', [seal('Vecini'), lookup('Vecini')]))[0].id;
    await expect(as(stranger, 'select public.invite_existing_to_group($1, $2)', [group, await accountId(relative)])).rejects.toThrow(/Neautorizat/);
    await expect(as(stranger, 'select public.group_management_decide_group($1, true)', [group])).rejects.toThrow(/Neautorizat/);
    await as(developer, 'select public.group_management_decide_group($1, true)', [group]);

    await as(stranger, 'select public.invite_existing_to_group($1, $2)', [group, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [group]);
    expect(await as<{ member_state: string }>(relative, 'select member_state from public.my_groups() where group_id = $1', [group]))
      .toEqual([{ member_state: 'activ' }]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    await as(relative, 'select public.set_group_schedule_delegation($1, $2, true)', [group, stranger]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: true }]);

    // Aceeași persoană poate fi și într-o familie.
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
  });

  it('un grup respins este șters și nu poate fi folosit', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, $2) as id', [seal('Cor'), lookup('Cor')]))[0].id;
    await as(developer, 'select public.group_management_decide_group($1, false)', [group]);
    expect((await db.query('select 1 from public.groups where id = $1', [group])).rows).toEqual([]);
    await expect(createMember(stranger, group, 'Bunic Test')).rejects.toThrow(/Neautorizat/);
  });

  it('administratorul creează membri fără limită în grupul social aprobat', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, $2) as id', [seal('Ajutor'), lookup('Ajutor')]))[0].id;
    await as(developer, 'select public.group_management_decide_group($1, true)', [group]);
    const member = await createMember(stranger, group, 'Bunică Test');
    expect(await as(stranger, 'select public.can_represent($1) as ok', [member])).toEqual([{ ok: true }]);
  });
});

describe('programare în numele unui membru', () => {
  it('expune administratorului grupului calendarele delegate ale membrilor, fără să expună străinii', async () => {
    const family = await createFamily(familyAdmin);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.set_group_schedule_delegation($1, $2, true)', [family, familyAdmin]);
    await db.query("update public.profiles set confession_priest_key = 'adrian_argintariu' where id = $1", [relative]);
    expect(await as<{ member_profile_id: string; priest_key: string; group_id: string }>(
      familyAdmin, 'select member_profile_id, priest_key, group_id from public.group_confession_calendar_members()',
    )).toEqual([{ member_profile_id: relative, priest_key: 'adrian_argintariu', group_id: family }]);
    expect(await as(stranger, 'select * from public.group_confession_calendar_members()')).toEqual([]);
  });

  it('reprezentantul alege duhovnicul, vede sesiunile, rezervă și anulează', async () => {
    await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
    const family = await createFamily(familyAdmin);
    const child = await createMember(familyAdmin, family, 'Copil Spovedanie');
    await db.query('insert into public.confession_edit_sessions (priest_key) select priest_key from public.confession_priests');
    const slot = (await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2) as id',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 10:30:00'],
    ))[0].id;
    await db.query('update public.confession_slots set published_at = now()');

    await expect(as(stranger, 'select * from public.confession_assignment_for($1)', [child])).rejects.toThrow(/Neautorizat/);
    expect(await as(familyAdmin, 'select * from public.confession_sessions_for($1, $2::date, $3::date)', [child, '2027-01-10', '2027-01-20'])).toEqual([]);
    await as(familyAdmin, `select public.set_confession_priest_for($1, 'alexandru_gherasim')`, [child]);

    const sessions = await as<{ slot_id: string; free_seats: number; member_booking_id: string | null }>(familyAdmin,
      'select slot_id, free_seats, member_booking_id from public.confession_sessions_for($1, $2::date, $3::date)', [child, '2027-01-10', '2027-01-20']);
    expect(sessions).toEqual([{ slot_id: slot, free_seats: 2, member_booking_id: null }]);

    expect(await as(familyAdmin, 'select public.book_first_confession_seat_for($1, $2) as seat', [child, slot])).toEqual([{ seat: 1 }]);
    await expect(as(familyAdmin, 'select public.book_first_confession_seat_for($1, $2)', [child, slot])).rejects.toThrow();
    const booking = (await db.query<{ id: string }>('select id from public.confession_bookings where profile_id = $1', [child])).rows[0].id;

    await expect(as(stranger, 'select public.cancel_confession_booking($1)', [booking])).rejects.toThrow(/Neautorizat/);
    await as(familyAdmin, 'select public.cancel_confession_booking($1)', [booking]);
    expect((await db.query('select id from public.confession_bookings where profile_id = $1', [child])).rows).toEqual([]);

    // Duhovnicul asignat se respectă și pentru membrii reprezentați.
    const other = (await as<{ id: string }>(developer,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 1) as id',
      ['adrian_argintariu', '2027-01-16 10:00:00', '2027-01-16 10:30:00'],
    ))[0].id;
    await db.query('update public.confession_slots set published_at = now()');
    await expect(as(familyAdmin, 'select public.book_first_confession_seat_for($1, $2)', [child, other])).rejects.toThrow(/duhovnicul/);
  });

  it('reprezentantul alege locul pentru membru, îi vede numele și schimbă titularul', async () => {
    await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
    const family = await createFamily(familyAdmin);
    const child = await createMember(familyAdmin, family, 'Copil Titular');
    await db.query('insert into public.confession_edit_sessions (priest_key) select priest_key from public.confession_priests');
    const slot = (await as<{ id: string }>(priest,
      'select public.create_confession_slot($1, $2::timestamp, $3::timestamp, 2) as id',
      ['alexandru_gherasim', '2027-01-15 10:00:00', '2027-01-15 10:30:00'],
    ))[0].id;
    await db.query('update public.confession_slots set published_at = now()');
    await db.query('delete from public.confession_edit_sessions');

    expect(await as(familyAdmin, 'select display_name from public.confession_bookable_members($1)', ['alexandru_gherasim']))
      .toEqual([{ display_name: seal('Copil Titular') }]);
    expect(await as(stranger, 'select * from public.confession_bookable_members($1)', ['alexandru_gherasim'])).toEqual([]);
    await expect(as(stranger, 'select public.book_confession_seat_for($1, $2, 2)', [child, slot])).rejects.toThrow(/Neautorizat/);

    const booking = (await as<{ id: string }>(familyAdmin, 'select public.book_confession_seat_for($1, $2, 2) as id', [child, slot]))[0].id;
    const calendar = async (actor: string) => (await as<{ seat_number: number; booking_id: string | null; booked_by: string | null; holder_profile_id: string | null }>(
      actor,
      'select seat_number, booking_id, booked_by, holder_profile_id from public.confession_calendar($1, $2, $3) where seat_number = 2',
      ['alexandru_gherasim', '2027-01-15', '2027-01-15'],
    ))[0];
    expect(await calendar(familyAdmin)).toEqual({ seat_number: 2, booking_id: booking, booked_by: seal('Copil Titular'), holder_profile_id: child });
    expect(await calendar(stranger)).toEqual({ seat_number: 2, booking_id: null, booked_by: null, holder_profile_id: null });

    await expect(as(stranger, 'select public.change_confession_booking_holder($1, null)', [booking])).rejects.toThrow(/Neautorizat/);
    const personal = (await as<{ id: string }>(familyAdmin, 'select public.change_confession_booking_holder($1, null) as id', [booking]))[0].id;
    expect(await calendar(familyAdmin)).toMatchObject({ booking_id: personal, booked_by: 'Cap Familie', holder_profile_id: familyAdmin });
    const back = (await as<{ id: string }>(familyAdmin, 'select public.change_confession_booking_holder($1, $2) as id', [personal, child]))[0].id;
    expect(await calendar(familyAdmin)).toMatchObject({ booking_id: back, holder_profile_id: child });

    // Gestionarul acționează direct din program: confirmare imediată și notificare în coadă, fără editare deschisă.
    const strangerAccount = Number(await accountId(stranger));
    expect(await as(priest, 'select public.manager_assign_confession_seat_now($1, 2, $2) as direct', [slot, strangerAccount])).toEqual([{ direct: true }]);
    expect(await calendar(priest)).toMatchObject({ booked_by: 'Străin Test', holder_profile_id: stranger });
    expect((await db.query('select kind, cancelled, added from public.confession_notifications order by profile_id')).rows).toHaveLength(2);
    expect((await db.query('select 1 from public.confession_edit_sessions')).rows).toEqual([]);
    const strangerBooking = (await calendar(priest)).booking_id;
    await expect(as(familyAdmin, 'select public.manager_cancel_confession_booking_now($1)', [strangerBooking])).rejects.toThrow(/Neautorizat/);
    expect(await as(priest, 'select public.manager_cancel_confession_booking_now($1) as direct', [strangerBooking])).toEqual([{ direct: true }]);
    expect((await calendar(priest)).booking_id).toBeNull();
  });
});

describe('asocierea calendarelor de spovedanie', () => {
  it('doar developerul leagă un calendar de un preot activ', async () => {
    await expect(as(admin, `select public.set_confession_priest_profile('alexandru_gherasim', $1)`, [priest])).rejects.toThrow(/Neautorizat/);
    await expect(as(developer, `select public.set_confession_priest_profile('alexandru_gherasim', $1)`, [relative])).rejects.toThrow(/preot/);
    await as(developer, `select public.set_confession_priest_profile('alexandru_gherasim', $1)`, [priest]);
    const links = await as<{ priest_key: string; profile_id: string | null }>(developer, 'select priest_key, profile_id from public.confession_priest_links()');
    expect(links.find((link) => link.priest_key === 'alexandru_gherasim')?.profile_id).toBe(priest);
    const options = await as<{ priest_key: string; can_manage: boolean }>(priest, 'select priest_key, can_manage from public.confession_priest_options()');
    expect(options.find((option) => option.priest_key === 'alexandru_gherasim')?.can_manage).toBe(true);
  });
});

describe('drepturile persoanei vizate', () => {
  it('exportă datele proprii și, pentru membrii fără acces, ale celor reprezentați', async () => {
    const family = await createFamily(familyAdmin);
    const child = await createMember(familyAdmin, family, 'Copil Export');
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);

    const [own] = await as<{ data: { profil: { nume_vizual: string }; grupuri: unknown[] } }>(familyAdmin, 'select public.personal_data_export($1) as data', [familyAdmin]);
    expect(own.data.profil.nume_vizual).toBe('Cap Familie');
    expect(own.data.grupuri).toHaveLength(1);
    const [childData] = await as<{ data: { profil: { acces_propriu: boolean } } }>(familyAdmin, 'select public.personal_data_export($1) as data', [child]);
    expect(childData.data.profil.acces_propriu).toBe(false);
    await expect(as(familyAdmin, 'select public.personal_data_export($1)', [relative])).rejects.toThrow(/Neautorizat/);
    await expect(as(stranger, 'select public.personal_data_export($1)', [familyAdmin])).rejects.toThrow(/Neautorizat/);
  });

  it('enoriașul își șterge contul și pe al membrului fără acces pe care îl reprezintă; preoții și străinii nu pot', async () => {
    const family = await createFamily(familyAdmin);
    const child = await createMember(familyAdmin, family, 'Copil Șters');
    await expect(as(stranger, 'select public.delete_own_account($1)', [child])).rejects.toThrow(/Neautorizat/);
    await expect(as(priest, 'select public.delete_own_account($1)', [priest])).rejects.toThrow(/invalid/);
    await expect(as(developer, 'select public.delete_own_account($1)', [developer])).rejects.toThrow(/invalid/);

    await as(familyAdmin, 'select public.delete_own_account($1)', [child]);
    await as(familyAdmin, 'select public.delete_own_account($1)', [familyAdmin]);
    expect((await db.query<{ is_active: boolean }>(
      'select is_active from public.profiles where id = any($1::uuid[]) order by is_active', [[child, familyAdmin]],
    )).rows).toEqual([{ is_active: false }, { is_active: false }]);

    await db.query(`update public.profiles set self_deleted_at = now() - interval '31 days' where self_deleted_at is not null`);
    await asServer(db, (tx) => tx.query('select * from public.purge_self_deleted_accounts(10)'));
    expect((await db.query('select id from public.profiles where id = any($1::uuid[])', [[child, familyAdmin]])).rows).toEqual([]);
    expect((await db.query('select id from public.groups')).rows).toEqual([]);
  });
});

describe('administrarea globală a familiei și grupurilor sociale', () => {
  it('preotul fără privilegiu poate solicita o familie care așteaptă aprobarea managerului', async () => {
    const priestApplicant = await createUser(db, 'Preot Solicitant Familie');
    await db.query("update public.profiles set role = 'preot' where id = $1", [priestApplicant]);
    const group = (await as<{ id: string }>(priestApplicant,
      'select public.request_family_group($1, $2) as id', [seal('Familia Preotului'), lookup('Familia Preotului')],
    ))[0].id;
    expect(await as<{ group_id: string; member_state: string; is_owner: boolean }>(
      priestApplicant, 'select group_id, member_state, is_owner from public.my_groups() where group_id = $1', [group],
    )).toEqual([{ group_id: group, member_state: 'activ', is_owner: true }]);
    expect((await as<{ group_id: string }>(
      developer, `select (item->>'group_id')::uuid as group_id from jsonb_array_elements(public.group_management_snapshot()->'group_requests') item`,
    ))).toEqual([{ group_id: group }]);
    await as(developer, 'select public.group_management_decide_group($1, true)', [group]);
    expect(await as<{ is_active: boolean }>(
      priestApplicant, 'select is_active from public.my_groups() where group_id = $1', [group],
    )).toEqual([{ is_active: true }]);
    const request = (await as<{ id: string }>(priestApplicant,
      'select public.request_group_member($1, $2, null, $3, $4, null, null, null, null, null, null) as id',
      ['familie', group, seal('Membru Cerut De Preot'), lookup('Membru Cerut De Preot')],
    ))[0].id;
    expect((await as<{ request_id: string }>(
      developer, `select item->>'request_id' as request_id from jsonb_array_elements(public.group_management_snapshot()->'requests') item`,
    ))).toEqual([{ request_id: request }]);
  });

  it('primul membru cu acces propriu adăugat de manager devine automat administrator', async () => {
    const family = (await as<{ id: string }>(developer,
      'select public.group_management_create_group($1, $2, $3) as id', ['familie', seal('Familia Automată'), lookup('Familia Automată')],
    ))[0].id;
    const noAccess = (await as<{ profile_id: string }>(developer,
      `select * from public.create_profile($1, $2, null, null, null, null, null, null, 'enorias', true)`,
      [seal('Copil Fără Acces'), lookup('Copil Fără Acces')],
    ))[0].profile_id;
    await as(developer, 'select public.group_management_set_member($1, $2, true, false, false)', [family, noAccess]);
    await as(developer, 'select public.group_management_set_member($1, $2, true, false, false)', [family, relative]);
    await as(developer, 'select public.group_management_set_member($1, $2, true, false, false)', [family, stranger]);
    expect((await db.query<{ profile_id: string; is_admin: boolean }>(
      'select profile_id, is_admin from public.group_members where group_id = $1 order by added_at, is_admin desc', [family],
    )).rows.map((row) => [row.profile_id, row.is_admin])).toEqual(expect.arrayContaining([
      [noAccess, false], [relative, true], [stranger, false],
    ]));
    // Membrii adăugați de manager intră direct, fără acceptarea invitației.
    expect(await as<{ member_state: string }>(stranger, 'select member_state from public.my_groups() where group_id = $1', [family]))
      .toEqual([{ member_state: 'activ' }]);
  });

  it('protejează snapshot-ul, mută apartenențele și procesează cereri cu sau fără e-mail', async () => {
    const manager = await createUser(db, 'Manager Grupuri');
    const familyAdmin = await createUser(db, 'Administrator Familie Nouă');
    const socialAdmin = await createUser(db, 'Administrator Social Nou');
    const member = await createUser(db, 'Membru Mutat');
    await grantFunction(manager, 'grupuri.gestionare');
    await expect(as(stranger, 'select public.group_management_snapshot()')).rejects.toThrow(/Neautorizat/);

    const family = (await as<{ id: string }>(manager,
      'select public.group_management_create_group($1, $2, $3) as id', ['familie', seal('Familia Manager'), lookup('Familia Manager')],
    ))[0].id;
    await as(manager, 'select public.group_management_set_member($1, $2, true, true, false)', [family, familyAdmin]);
    await as(manager, 'select public.group_management_set_member($1, $2, true, false, false)', [family, member]);

    const social = (await as<{ id: string }>(manager,
      'select public.group_management_create_group($1, $2, $3) as id', ['social', seal('Grup Manager'), lookup('Grup Manager')],
    ))[0].id;
    await as(manager, 'select public.group_management_set_member($1, $2, true, true, false)', [social, socialAdmin]);
    await as(manager, 'select public.group_management_set_member($1, $2, true, false, false)', [social, member]);
    expect(await as<{ group_id: string }>(member, 'select group_id from public.my_groups() order by kind'))
      .toEqual([{ group_id: family }, { group_id: social }]);

    await as(manager, 'select public.group_management_set_member($1, $2, true, false, true)', [social, member]);
    expect(await as<{ kind: string; group_id: string }>(member, 'select kind, group_id from public.my_groups()'))
      .toEqual([{ kind: 'social', group_id: social }]);

    const noAccessRequest = (await as<{ id: string }>(member,
      `select public.request_group_member($1, $2, null, $3, $4, null, null, null, null, null, null) as id`,
      ['social', social, seal('Membru Fără Acces'), lookup('Membru Fără Acces')],
    ))[0].id;
    const noAccessProfile = (await as<{ id: string }>(manager,
      'select public.group_management_decide_request($1, true) as id', [noAccessRequest],
    ))[0].id;
    expect((await db.query<{ auth_user_id: string | null }>('select auth_user_id from public.profiles where id = $1', [noAccessProfile])).rows)
      .toEqual([{ auth_user_id: null }]);
    await expect(as(manager,
      'select public.group_management_set_member($1, $2, true, true, false)', [social, noAccessProfile],
    )).rejects.toThrow(/acces propriu/);
    await as(manager, 'select public.group_management_set_member($1, $2, false, false, false)', [social, noAccessProfile]);
    expect((await db.query('select 1 from public.profiles where id = $1', [noAccessProfile])).rows).toHaveLength(1);

    const emailRequest = (await as<{ id: string }>(member,
      `select public.request_group_member($1, $2, null, $3, $4, null, null, $5, $6, null, null) as id`,
      ['social', social, seal('Membru Cu Invitație'), lookup('Membru Cu Invitație'), seal('nou@example.test'), lookup('nou@example.test')],
    ))[0].id;
    const pendingProfile = (await as<{ id: string }>(manager,
      'select public.group_management_decide_request($1, true) as id', [emailRequest],
    ))[0].id;
    const invitation = (await as<{ email: string }>(manager,
      'select email from public.group_management_send_invitation($1, $2, 7)', [pendingProfile, 'a'.repeat(64)],
    ))[0];
    expect(invitation.email).toBe(seal('nou@example.test'));

    const orphanWithEmail = (await as<{ profile_id: string }>(manager,
      `select * from public.create_profile($1, $2, null, null, $3, $4, null, null, 'enorias', true)`,
      [seal('Orfan Cu E-mail'), lookup('Orfan Cu E-mail'), seal('orfan@example.test'), lookup('orfan@example.test')],
    ))[0].profile_id;
    expect((await as<{ email: string }>(manager,
      'select email from public.group_management_send_invitation($1, $2, 7)', [orphanWithEmail, 'b'.repeat(64)],
    ))[0].email).toBe(seal('orfan@example.test'));
    expect((await db.query<{ is_active: boolean; enrollment_pending: boolean }>(
      'select is_active, enrollment_pending from public.profiles where id = $1', [orphanWithEmail],
    )).rows[0]).toEqual({ is_active: false, enrollment_pending: true });

    await as(manager, 'select public.group_management_delete_group($1)', [social]);
    const snapshot = (await as<{ data: { users: { profile_id: string; orphaned: boolean }[] } }>(
      manager, 'select public.group_management_snapshot() as data',
    ))[0].data;
    expect(snapshot.users.find((user) => user.profile_id === noAccessProfile)?.orphaned).toBe(true);

    const emptyFamily = (await as<{ id: string }>(manager,
      'select public.group_management_create_group($1, $2, $3) as id', ['familie', seal('Familia fără admin'), lookup('Familia fără admin')],
    ))[0].id;
    await as(manager, 'select public.group_management_set_member($1, $2, true, true, false)', [emptyFamily, socialAdmin]);
    await as(manager, 'select public.group_management_set_member($1, $2, true, false, false)', [emptyFamily, socialAdmin]);
    expect((await db.query('select 1 from public.groups where id = $1', [emptyFamily])).rows).toEqual([]);
  });
});
