import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { parishToday } from '../../src/lib/subscriptions';
import { asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let admin: string;
let volunteer: string;
let parishioner: string;
let neighbour: string;

async function as<T extends Record<string, unknown> = Record<string, unknown>>(actor: string, sql: string, params: unknown[] = []) {
  return (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;
}

function monthStart(offset: number): string {
  const [year, month] = parishToday().split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
}

async function accountId(profile: string): Promise<string> {
  return (await db.query<{ account_id: string }>('select account_id::text from public.profiles where id = $1', [profile])).rows[0].account_id;
}

async function createService(actor = admin, options: { period?: string; price?: number; home?: boolean; active?: boolean; name?: string } = {}) {
  return (await as<{ id: string }>(actor, 'select public.save_subscription_service(null, $1, $2, $3, $4, $5, $6) as id', [
    options.name ?? 'Ziarul Test', 'Publicație săptămânală', options.period ?? 'lunar', options.price ?? 500, options.home ?? true, options.active ?? true,
  ]))[0].id;
}

async function request(actor: string, service: string, copies = 1, delivery = 'ridicare', address: string | null = null) {
  return (await as<{ id: string }>(actor, 'select public.request_subscription($1, $2, $3, $4) as id', [service, copies, delivery, address]))[0].id;
}

async function mine(actor: string) {
  return as<{ subscription_id: string; status: string; due_periods: number; paid_periods: number; owed_cents: string; paid_until: string | null; next_due: string | null; delivery_address: string | null }>(
    actor,
    `select subscription_id, status, due_periods, paid_periods, owed_cents::text, paid_until::text, next_due::text, delivery_address
     from public.my_subscriptions()`,
  );
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  admin = await createUser(db, 'Pr. Administrator');
  volunteer = await createUser(db, 'Voluntar Test');
  parishioner = await createUser(db, 'Enoriaș Test');
  neighbour = await createUser(db, 'Vecin Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`update public.profiles set role = 'preot', is_admin = true where id = $1`, [admin]);
  await db.query(`insert into public.user_functions (user_id, function_key) values ($1, 'abonamente.gestionare')`, [volunteer]);
  await db.query('update public.profiles set email = $1, email_lookup = $2 where id = $3', [seal('enorias@example.test'), lookup('enorias@example.test'), parishioner]);
});

describe('servicii cu abonare', () => {
  it('se gestionează doar cu `abonamente.gestionare`; enoriașii văd doar serviciile active', async () => {
    await expect(createService(parishioner)).rejects.toThrow(/Neautorizat/);
    const active = await createService(volunteer);
    await createService(admin, { name: 'Revista Inactivă', active: false });
    await createService(developer, { name: 'Calendar' });
    await expect(createService(admin, { name: 'ziarul test' })).rejects.toThrow(/duplicate|unique/i);

    const visible = await as<{ name: string }>(parishioner, 'select name from public.subscription_services_list()');
    expect(visible.map((s) => s.name)).toEqual(['Calendar', 'Ziarul Test']);
    expect((await as(admin, 'select * from public.subscription_services_admin()')).length).toBe(3);
    await expect(as(parishioner, 'select * from public.subscription_services_admin()')).rejects.toThrow(/Neautorizat/);
    await expect(as(parishioner, 'select * from public.subscriptions_admin_list(null)')).rejects.toThrow(/Neautorizat/);
    expect(active).toBeTruthy();
  });

  it('tabelele nu sunt accesibile direct', async () => {
    await createService();
    await expect(as(parishioner, 'select * from public.subscription_services')).rejects.toThrow(/permission denied/);
    await expect(as(parishioner, 'select * from public.subscriptions')).rejects.toThrow(/permission denied/);
    await expect(as(volunteer, 'select * from public.subscription_payments')).rejects.toThrow(/permission denied/);
  });

  it('perioada nu se mai poate schimba după prima abonare', async () => {
    const service = await createService();
    await as(admin, `select public.save_subscription_service($1, 'Ziarul Test', '', 'anual', 6000, true, true)`, [service]);
    await request(parishioner, service);
    await expect(as(admin, `select public.save_subscription_service($1, 'Ziarul Test', '', 'lunar', 500, true, true)`, [service]))
      .rejects.toThrow(/Perioada/);
    await as(admin, `select public.save_subscription_service($1, 'Ziarul Test', '', 'anual', 7000, false, true)`, [service]);
  });
});

describe('cererea și confirmarea abonării', () => {
  it('enoriașul cere, gestionarul confirmă și primește e-mailul criptat pentru notificare', async () => {
    const service = await createService();
    const id = await request(parishioner, service, 2, 'domiciliu', seal('Str. Exemplu 1'));
    await expect(request(parishioner, service)).rejects.toThrow(/duplicate|unique/i);
    expect((await mine(parishioner))[0]).toMatchObject({ status: 'cerere', due_periods: 0, delivery_address: seal('Str. Exemplu 1') });
    expect(await mine(neighbour)).toEqual([]);

    await expect(as(parishioner, 'select public.approve_subscription($1, $2)', [id, monthStart(0)])).rejects.toThrow(/Neautorizat/);
    await expect(as(volunteer, 'select public.approve_subscription($1, $2)', [id, monthStart(-48)])).rejects.toThrow(/Luna/);
    await expect(as(volunteer, 'select public.approve_subscription($1, $2)', [id, `${monthStart(0).slice(0, 8)}15`])).rejects.toThrow();
    const [{ email }] = await as<{ email: string }>(volunteer, 'select public.approve_subscription($1, $2) as email', [id, monthStart(0)]);
    expect(email).toBe(seal('enorias@example.test'));
    expect((await mine(parishioner))[0]).toMatchObject({ status: 'activ', due_periods: 1, owed_cents: '1000' });
    await expect(as(parishioner, 'select public.delete_subscription_request($1)', [id])).rejects.toThrow(/confirmat/);
  });

  it('livrarea la domiciliu cere o adresă criptată și un serviciu care o permite', async () => {
    const pickupOnly = await createService(admin, { home: false });
    await expect(request(parishioner, pickupOnly, 1, 'domiciliu', seal('Str. Exemplu 1'))).rejects.toThrow(/invalid/i);
    const service = await createService(admin, { name: 'Alt Ziar' });
    await expect(request(parishioner, service, 1, 'domiciliu', null)).rejects.toThrow(/invalid/i);
    await expect(request(parishioner, service, 1, 'domiciliu', 'Str. în clar 1')).rejects.toThrow(/invalid/i);
    await expect(request(parishioner, service, 21)).rejects.toThrow(/invalid/i);
  });

  it('cererea se retrage de enoriaș sau se respinge de gestionar; alții nu o pot modifica', async () => {
    const service = await createService();
    const id = await request(parishioner, service);
    await expect(as(neighbour, 'select public.delete_subscription_request($1)', [id])).rejects.toThrow(/Neautorizat/);
    await expect(as(neighbour, `select public.update_subscription_details($1, 1, 'ridicare', null)`, [id])).rejects.toThrow(/Neautorizat/);
    await as(parishioner, `select public.update_subscription_details($1, 3, 'ridicare', null)`, [id]);
    await as(parishioner, 'select public.delete_subscription_request($1)', [id]);
    expect(await mine(parishioner)).toEqual([]);

    const again = await request(parishioner, service);
    await as(volunteer, 'select public.delete_subscription_request($1)', [again]);
    expect(await mine(parishioner)).toEqual([]);
  });

  it('gestionarul abonează direct după ID-ul contului', async () => {
    const service = await createService();
    const rows = await as<{ subscription_id: string; email: string | null }>(volunteer,
      `select * from public.create_subscription_for_account($1, $2, 1, 'ridicare', null, $3)`, [service, await accountId(neighbour), monthStart(-1)]);
    expect(rows[0].email).toBeNull();
    expect((await mine(neighbour))[0]).toMatchObject({ status: 'activ', due_periods: 2 });
    await expect(as(volunteer, `select * from public.create_subscription_for_account($1, 999999, 1, 'ridicare', null, $2)`, [service, monthStart(0)]))
      .rejects.toThrow(/inexistent/);
  });
});

describe('plăți și restanțe', () => {
  async function activeSubscription(startOffset: number, period = 'lunar', copies = 1) {
    const service = await createService(admin, { period, price: 500 });
    const id = await request(parishioner, service, copies);
    await as(admin, 'select public.approve_subscription($1, $2)', [id, monthStart(startOffset)]);
    return { service, id };
  }

  it('fiecare plată acoperă perioade consecutive; restanța scade', async () => {
    const { id } = await activeSubscription(-2, 'lunar', 2);
    expect((await mine(parishioner))[0]).toMatchObject({ due_periods: 3, paid_periods: 0, owed_cents: '3000', paid_until: null, next_due: monthStart(-2) });

    await expect(as(parishioner, `select public.record_subscription_payment($1, 1, 1000, 'numerar', $2)`, [id, parishToday()])).rejects.toThrow(/Neautorizat/);
    await as(volunteer, `select public.record_subscription_payment($1, 2, 2000, 'numerar', $2)`, [id, parishToday()]);
    const [first] = await mine(parishioner);
    expect(first).toMatchObject({ paid_periods: 2, owed_cents: '1000', next_due: monthStart(0) });
    expect(first.paid_until).toBe(new Date(Date.parse(`${monthStart(0)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));

    await as(volunteer, `select public.record_subscription_payment($1, 3, 3000, 'transfer', $2)`, [id, parishToday()]);
    expect((await mine(parishioner))[0]).toMatchObject({ paid_periods: 5, owed_cents: '0', next_due: monthStart(3) });

    const payments = await as<{ covers_from: string; covers_to: string }>(parishioner,
      'select covers_from::text, covers_to::text from public.my_subscription_payments() order by covers_from');
    expect(payments.map((p) => p.covers_from)).toEqual([monthStart(-2), monthStart(0)]);
    expect(await as(neighbour, 'select * from public.my_subscription_payments()')).toEqual([]);
  });

  it('datele plății nu pot fi în viitor, iar cererile neconfirmate nu primesc plăți', async () => {
    const service = await createService();
    const pending = await request(parishioner, service);
    await expect(as(admin, `select public.record_subscription_payment($1, 1, 500, 'numerar', $2)`, [pending, parishToday()])).rejects.toThrow(/invalid/i);
    await as(admin, 'select public.approve_subscription($1, $2)', [pending, monthStart(0)]);
    await expect(as(admin, `select public.record_subscription_payment($1, 1, 500, 'numerar', $2)`, [pending, monthStart(2)])).rejects.toThrow(/invalid/i);
  });

  it('doar ultima plată valabilă se poate anula', async () => {
    const { id, service } = await activeSubscription(-1);
    await as(admin, `select public.record_subscription_payment($1, 1, 500, 'numerar', $2)`, [id, parishToday()]);
    await as(admin, `select public.record_subscription_payment($1, 1, 500, 'numerar', $2)`, [id, parishToday()]);
    const payments = await as<{ payment_id: string }>(admin,
      'select payment_id from public.subscription_payments_admin($1) order by covers_from', [service]);
    await expect(as(admin, 'select public.cancel_subscription_payment($1)', [payments[0].payment_id])).rejects.toThrow(/ultima/);
    await as(admin, 'select public.cancel_subscription_payment($1)', [payments[1].payment_id]);
    expect((await mine(parishioner))[0]).toMatchObject({ paid_periods: 1, owed_cents: '500' });
    await as(admin, 'select public.cancel_subscription_payment($1)', [payments[0].payment_id]);
    expect((await mine(parishioner))[0]).toMatchObject({ paid_periods: 0, owed_cents: '1000' });
  });

  it('încheierea șterge adresa și limitează plățile la perioadele începute', async () => {
    const service = await createService(admin, { period: 'trimestrial' });
    const id = await request(parishioner, service, 1, 'domiciliu', seal('Str. Exemplu 1'));
    await as(admin, 'select public.approve_subscription($1, $2)', [id, monthStart(-4)]);
    expect((await mine(parishioner))[0]).toMatchObject({ due_periods: 2 });

    await expect(as(admin, 'select public.end_subscription($1, $2)', [id, monthStart(2)])).rejects.toThrow(/invalid/i);
    await as(admin, 'select public.end_subscription($1, $2)', [id, monthStart(0)]);
    const [ended] = await mine(parishioner);
    expect(ended).toMatchObject({ status: 'incheiat', due_periods: 2, delivery_address: null });
    await expect(as(admin, `select public.record_subscription_payment($1, 3, 1500, 'numerar', $2)`, [id, parishToday()])).rejects.toThrow(/depășește/);
    await as(admin, `select public.record_subscription_payment($1, 2, 1000, 'numerar', $2)`, [id, parishToday()]);
    expect((await mine(parishioner))[0]).toMatchObject({ owed_cents: '0', next_due: null });
    await expect(as(parishioner, `select public.update_subscription_details($1, 1, 'ridicare', null)`, [id])).rejects.toThrow(/încheiat/);
  });

  it('reamintirile vizează abonații cu restanță și e-mail, cel mult o dată la 7 zile', async () => {
    const { service } = await activeSubscription(-1);
    await as(admin, `select * from public.create_subscription_for_account($1, $2, 1, 'ridicare', null, $3)`, [service, await accountId(neighbour), monthStart(0)]);

    const targets = await as<{ subscription_id: string; email: string }>(volunteer, 'select * from public.subscription_reminder_targets($1)', [service]);
    expect(targets.map((t) => t.email)).toEqual([seal('enorias@example.test')]);
    await expect(as(parishioner, 'select * from public.subscription_reminder_targets($1)', [service])).rejects.toThrow(/Neautorizat/);
    await as(volunteer, 'select public.mark_subscriptions_reminded($1)', [[targets[0].subscription_id]]);
    expect(await as(volunteer, 'select * from public.subscription_reminder_targets($1)', [service])).toEqual([]);
  });
});

describe('date personale', () => {
  it('exportul include abonamentele și plățile, iar ștergerea contului le elimină', async () => {
    const service = await createService();
    const id = await request(parishioner, service, 1, 'domiciliu', seal('Str. Exemplu 1'));
    await as(admin, 'select public.approve_subscription($1, $2)', [id, monthStart(0)]);
    await as(admin, `select public.record_subscription_payment($1, 1, 500, 'numerar', $2)`, [id, parishToday()]);

    const [{ data }] = await as<{ data: { abonamente: { serviciu: string; adresa_livrare: string; plati: unknown[] }[] } }>(
      parishioner, 'select public.personal_data_export($1) as data', [parishioner]);
    expect(data.abonamente).toMatchObject([{ serviciu: 'Ziarul Test', adresa_livrare: seal('Str. Exemplu 1') }]);
    expect(data.abonamente[0].plati).toHaveLength(1);

    await db.query('delete from public.profiles where id = $1', [parishioner]);
    expect((await db.query('select 1 from public.subscriptions')).rows).toEqual([]);
    expect((await db.query('select 1 from public.subscription_payments')).rows).toEqual([]);
  });
});
