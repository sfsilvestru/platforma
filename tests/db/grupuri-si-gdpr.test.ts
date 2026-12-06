import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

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

async function createFamily(owner = familyAdmin, quota = 0) {
  return (await as<{ id: string }>(owner, 'select public.create_family_group($1, $2) as id', [seal('Familia Test'), quota]))[0].id;
}

async function createMember(owner: string, group: string, name: string) {
  return (await as<{ profile_id: string }>(owner,
    'select * from public.create_group_member($1, $2, $3, null, null, null, null)', [group, seal(name), lookup(name)],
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
  it('se acordă de un preot cu `familie.acordare`, doar enoriașilor, după ID-ul contului', async () => {
    await expect(as(priest, 'select public.set_family_admin($1, true)', [await accountId(relative)])).rejects.toThrow(/Neautorizat/);
    await grantFunction(priest, 'familie.acordare');
    await as(priest, 'select public.set_family_admin($1, true)', [await accountId(relative)]);
    expect((await as<{ display_name: string }>(priest, 'select display_name from public.family_admins_list()')).map((r) => r.display_name).sort())
      .toEqual(['Cap Familie', 'Rudă Test']);
    await expect(as(priest, 'select public.set_family_admin($1, true)', [await accountId(admin)])).rejects.toThrow(/enoriașii/);
    await as(priest, 'select public.set_family_admin($1, false)', [await accountId(relative)]);
    expect(await as(relative, `select public.has_function('familie.administrare') as ok`)).toEqual([{ ok: false }]);
  });

  it('administratorul o are implicit, iar delegarea generală de moderare nu ajunge', async () => {
    await as(admin, 'select public.set_family_admin($1, true)', [await accountId(relative)]);
    await grantFunction(stranger, 'privilegii.delegare_moderare');
    await expect(as(stranger, `select public.set_user_function($1, 'familie.administrare', true)`, [relative])).rejects.toThrow(/Neautorizat/);
  });

  it('`familie.acordare` se poate da doar preoților', async () => {
    await expect(as(developer, `select public.set_user_function($1, 'familie.acordare', true)`, [relative])).rejects.toThrow(/preoții/);
    await as(developer, `select public.set_user_function($1, 'familie.acordare', true)`, [priest]);
  });
});

describe('grup de tip familie', () => {
  it('preia cotele inițiale ale profilului când se creează familia sau grupul social', async () => {
    await db.query('update public.profiles set family_member_quota = 2 where id = $1', [familyAdmin]);
    const family = await createFamily(familyAdmin, 0);
    expect((await db.query<{ member_quota_approved: number }>(
      'select member_quota_approved from public.groups where id = $1', [family],
    )).rows).toEqual([{ member_quota_approved: 2 }]);

    await db.query('update public.profiles set social_member_quota = 3 where id = $1', [stranger]);
    const social = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, 0) as id', [seal('Grup cu cotă')]))[0].id;
    await as(admin, 'select public.decide_group_request($1, true)', [social]);
    expect((await db.query<{ member_quota_approved: number }>(
      'select member_quota_approved from public.groups where id = $1', [social],
    )).rows).toEqual([{ member_quota_approved: 3 }]);
  });

  it('membrul existent intră doar după acord, iar o persoană are o singură familie', async () => {
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await expect(createFamily()).rejects.toThrow(/deja/);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    expect((await as<{ member_state: string }>(relative, 'select member_state from public.my_groups()'))).toEqual([{ member_state: 'acord' }]);

    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: true }]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);

    await grantFunction(stranger, 'familie.administrare');
    const other = await createFamily(stranger);
    await expect(as(stranger, 'select public.invite_existing_to_group($1, $2)', [other, await accountId(relative)])).rejects.toThrow();
  });

  it('membrul poate refuza sau părăsi familia; administratorul nu poate fi eliminat', async () => {
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, false)', [family]);
    expect(await as(relative, 'select * from public.my_groups()')).toEqual([]);

    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(relative, 'select public.leave_group($1)', [family]);
    await expect(as(familyAdmin, 'select public.leave_group($1)', [family])).rejects.toThrow();
  });

  it('membrii noi se creează doar în cota aprobată de un administrator', async () => {
    const family = await createFamily(familyAdmin, 1);
    await expect(createMember(familyAdmin, family, 'Copil Unu')).rejects.toThrow(/Cota/);

    const approvals = await as<{ item_type: string; group_id: string }>(admin, 'select item_type, group_id from public.group_approvals()');
    expect(approvals).toEqual([{ item_type: 'cota', group_id: family }]);
    await expect(as(familyAdmin, 'select public.decide_group_request($1, true)', [family])).rejects.toThrow(/Neautorizat/);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);

    const child = await createMember(familyAdmin, family, 'Copil Unu');
    await expect(createMember(familyAdmin, family, 'Copil Doi')).rejects.toThrow(/Cota/);
    const members = await as<{ display_name: string; has_own_access: boolean; created_by_group: boolean }>(familyAdmin,
      'select display_name, has_own_access, created_by_group from public.group_members_list($1)', [family]);
    expect(members).toEqual([
      { display_name: 'Cap Familie', has_own_access: true, created_by_group: false },
      { display_name: seal('Copil Unu'), has_own_access: false, created_by_group: true },
    ]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [child])).toEqual([{ ok: true }]);
    await expect(as(familyAdmin, 'select public.remove_group_member($1, $2)', [family, child])).rejects.toThrow(/acces propriu/);

    await as(familyAdmin, 'select public.request_group_quota($1, 3)', [family]);
    await as(admin, 'select public.decide_group_request($1, false)', [family]);
    await expect(createMember(familyAdmin, family, 'Copil Doi')).rejects.toThrow(/Cota/);
  });

  it('invitațiile existente consumă cotă, iar administratorul secundar poate gestiona grupul', async () => {
    const family = await createFamily(familyAdmin, 2);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(familyAdmin, 'select public.set_group_member_admin($1, $2, true)', [family, relative]);

    expect(await as(familyAdmin, 'select public.create_group_member($1, $2, $3, null, null, null, null)', [
      family, seal('Copil Doi'), lookup('Copil Doi'),
    ])).toHaveLength(1);
    await expect(as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(stranger)]))
      .rejects.toThrow(/Cota/);

    await as(relative, 'select public.request_group_quota($1, 3)', [family]);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(relative, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(stranger)]);
    expect(await as<{ is_owner: boolean }>(relative, 'select is_owner from public.my_groups() where group_id = $1', [family]))
      .toEqual([{ is_owner: true }]);
    const [exported] = await as<{ data: { grupuri: { administrator_grup: boolean }[] } }>(
      relative, 'select public.personal_data_export($1) as data', [relative],
    );
    expect(exported.data.grupuri).toEqual([expect.objectContaining({ administrator_grup: true })]);
    await as(relative, 'select public.set_group_member_admin($1, $2, false)', [family, relative]);
    await expect(as(familyAdmin, 'select public.set_group_member_admin($1, $2, false)', [family, familyAdmin]))
      .rejects.toThrow(/cel puțin un administrator/);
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
    const family = await createFamily(familyAdmin, 3);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);

    await as(familyAdmin, 'select public.invite_existing_to_group_by_lookup($1, $2, $3)', [family, 'display_name', lookup('Rudă Test')]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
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
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await as(familyAdmin, 'select public.set_group_member_admin($1, $2, true)', [family, relative]);
    await as(familyAdmin, 'select public.request_account_deletion($1)', [familyAdmin]);

    await as(admin, 'select public.delete_profile_account($1)', [familyAdmin]);
    expect((await db.query<{ owner_id: string }>('select owner_id from public.groups where id = $1', [family])).rows)
      .toEqual([{ owner_id: relative }]);
    expect(await as<{ group_id: string; is_owner: boolean }>(
      relative, 'select group_id, is_owner from public.my_groups() where group_id = $1', [family],
    )).toEqual([{ group_id: family, is_owner: true }]);
    await as(relative, 'select public.request_group_quota($1, 2)', [family]);
  });

  it('fără dreptul de administrare, familia nu mai poate fi gestionată și nu se mai reprezintă', async () => {
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [family]);
    await db.query(`delete from public.user_functions where user_id = $1 and function_key = 'familie.administrare'`, [familyAdmin]);
    expect(await as(familyAdmin, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    await expect(as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(stranger)])).rejects.toThrow(/Neautorizat/);
  });

  it('refuză numele de grup necriptat și creatorii fără drept', async () => {
    await expect(as(familyAdmin, `select public.create_family_group('Familia Clar', 0)`)).rejects.toThrow(/invalidă/);
    await expect(as(relative, 'select public.create_family_group($1, 0)', [seal('Familia')])).rejects.toThrow(/Neautorizat/);
  });
});

describe('grup social', () => {
  it('grupul și fiecare membru existent se aprobă; membrul trebuie să accepte', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, 1) as id', [seal('Vecini')]))[0].id;
    await expect(as(stranger, 'select public.invite_existing_to_group($1, $2)', [group, await accountId(relative)])).rejects.toThrow(/Neautorizat/);
    await expect(as(stranger, 'select public.decide_group_request($1, true)', [group])).rejects.toThrow(/Neautorizat/);
    expect((await as<{ item_type: string }>(admin, 'select item_type from public.group_approvals()'))).toEqual([{ item_type: 'grup' }]);
    await as(admin, 'select public.decide_group_request($1, true)', [group]);

    await as(stranger, 'select public.invite_existing_to_group($1, $2)', [group, await accountId(relative)]);
    await as(relative, 'select public.respond_group_invitation($1, true)', [group]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: false }]);
    expect((await as<{ item_type: string }>(developer, 'select item_type from public.group_approvals()'))).toEqual([{ item_type: 'membru' }]);
    await as(developer, 'select public.decide_group_member($1, $2, true)', [group, relative]);
    expect(await as(stranger, 'select public.can_represent($1) as ok', [relative])).toEqual([{ ok: true }]);

    // Aceeași persoană poate fi și într-o familie.
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    await as(familyAdmin, 'select public.invite_existing_to_group($1, $2)', [family, await accountId(relative)]);
  });

  it('un grup respins nu poate fi folosit, iar aprobarea cere funcția', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, 2) as id', [seal('Cor')]))[0].id;
    await expect(as(priest, 'select * from public.group_approvals()')).rejects.toThrow(/Neautorizat/);
    await as(admin, 'select public.decide_group_request($1, false)', [group]);
    await expect(createMember(stranger, group, 'Bunic Test')).rejects.toThrow(/Neautorizat/);
  });

  it('cota aprobată odată cu grupul permite crearea de conturi', async () => {
    const group = (await as<{ id: string }>(stranger, 'select public.request_social_group($1, 1) as id', [seal('Ajutor')]))[0].id;
    await as(admin, 'select public.decide_group_request($1, true)', [group]);
    const member = await createMember(stranger, group, 'Bunică Test');
    expect(await as(stranger, 'select public.can_represent($1) as ok', [member])).toEqual([{ ok: true }]);
  });
});

describe('programare în numele unui membru', () => {
  it('reprezentantul alege duhovnicul, vede sesiunile, rezervă și anulează', async () => {
    await db.query("update public.confession_priests set profile_id = $1 where priest_key = 'alexandru_gherasim'", [priest]);
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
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
    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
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
    const family = await createFamily(familyAdmin, 2);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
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

  it('ștergerea cere o cerere, iar administratorul nu poate șterge preoți', async () => {
    await expect(as(admin, 'select public.delete_profile_account($1)', [stranger])).rejects.toThrow(/Neautorizat/);
    await as(stranger, 'select public.request_account_deletion($1)', [stranger]);
    expect((await as<{ account_id: string }>(admin, 'select account_id::text from public.account_deletion_requests_list()')))
      .toEqual([{ account_id: await accountId(stranger) }]);
    await expect(as(relative, 'select * from public.account_deletion_requests_list()')).rejects.toThrow(/Neautorizat/);

    const authUser = (await db.query<{ auth_user_id: string }>('select auth_user_id from public.profiles where id = $1', [stranger])).rows[0].auth_user_id;
    expect(await as(admin, 'select public.delete_profile_account($1) as auth', [stranger])).toEqual([{ auth: authUser }]);
    expect((await db.query('select id from public.profiles where id = $1', [stranger])).rows).toEqual([]);

    await as(priest, 'select public.request_account_deletion($1)', [priest]);
    await expect(as(admin, 'select public.delete_profile_account($1)', [priest])).rejects.toThrow(/Neautorizat/);
    await as(developer, 'select public.delete_profile_account($1)', [priest]);
    await expect(as(developer, 'select public.delete_profile_account($1)', [developer])).rejects.toThrow(/invalid/);
  });

  it('cererea se poate anula, iar administratorul unei familii cu membri fără acces nu se șterge înaintea lor', async () => {
    await as(relative, 'select public.request_account_deletion($1)', [relative]);
    await as(relative, 'select public.cancel_account_deletion($1)', [relative]);
    expect(await as(relative, 'select public.account_deletion_requested_at($1) as at', [relative])).toEqual([{ at: null }]);

    const family = await createFamily(familyAdmin, 1);
    await as(admin, 'select public.decide_group_request($1, true)', [family]);
    const child = await createMember(familyAdmin, family, 'Copil Șters');
    await as(familyAdmin, 'select public.request_account_deletion($1)', [familyAdmin]);
    await expect(as(admin, 'select public.delete_profile_account($1)', [familyAdmin])).rejects.toThrow(/fără acces propriu/);

    await as(familyAdmin, 'select public.request_account_deletion($1)', [child]);
    await as(admin, 'select public.delete_profile_account($1)', [child]);
    await as(admin, 'select public.delete_profile_account($1)', [familyAdmin]);
    expect((await db.query('select id from public.groups')).rows).toEqual([]);
  });
});
