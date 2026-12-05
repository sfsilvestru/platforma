import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser, lookup, seal } from './harness';

let db: PGlite;
let developer: string;
let priest: string;
let secondPriest: string;
let parishioner: string;
let neighbour: string;

async function as<T extends Record<string, unknown> = Record<string, unknown>>(actor: string | null, sql: string, params: unknown[] = []) {
  return (await asUser(db, actor, (tx) => tx.query<T>(sql, params))).rows;
}

async function server<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await asServer(db, (tx) => tx.query<T>(sql, params))).rows;
}

async function accountId(profile: string): Promise<number> {
  return Number((await db.query<{ account_id: string }>('select account_id::text from public.profiles where id = $1', [profile])).rows[0].account_id);
}

async function myMailboxes(actor: string) {
  return as<{ mailbox_id: string; kind: string; is_owner: boolean; can_send_external: boolean; can_broadcast: boolean }>(
    actor,
    'select mailbox_id, kind::text, is_owner, can_send_external, can_broadcast from public.mail_my_mailboxes()',
  );
}

async function createMailbox(actor: string, kind: 'parohie' | 'preot', local: string, owner: string | null, name: string | null = null) {
  const owned = owner ? await accountId(owner) : null;
  return (await as<{ id: string }>(actor, 'select public.mail_admin_create_mailbox($1, $2, $3, $4, $5) as id', [
    kind, name, owned, seal(local), lookup(local),
  ]))[0].id;
}

interface SendOptions {
  targetProfile?: string | null;
  targetMailbox?: string | null;
  external?: string | null;
  replyTo?: string | null;
}

async function send(actor: string, mailbox: string, options: SendOptions = {}) {
  const id = randomUUID();
  const rows = await as<{ message_id: string; recipient_message_id: string | null; delivery: string }>(
    actor,
    `select message_id, recipient_message_id, delivery::text from public.mail_record_send(
       $1, $2, $3, 120, false, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, null)`,
    [
      mailbox, id, `mail/${id}`, seal('Subiect'), seal('Expeditor'), seal('Destinatar'),
      options.external ? seal(options.external) : null, options.external ? lookup(options.external) : null,
      options.targetProfile ?? null, options.targetMailbox ?? null, Boolean(options.external), `<${id}@example.test>`,
      options.replyTo ?? null,
    ],
  );
  return { id, ...rows[0] };
}

async function list(actor: string, mailbox: string, folder: string) {
  return as<{ id: string; direction: string; channel: string }>(
    actor,
    'select id, direction::text, channel::text from public.mail_list($1, $2, null, null, 50)',
    [mailbox, folder],
  );
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  priest = await createUser(db, 'Pr. Test');
  secondPriest = await createUser(db, 'Pr. Doi');
  parishioner = await createUser(db, 'Enoriaș Test');
  neighbour = await createUser(db, 'Vecin Test');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`update public.profiles set role = 'preot' where id in ($1, $2)`, [priest, secondPriest]);
  await db.query('update public.profiles set email = $1, email_lookup = $2 where id = $3', [seal('enorias@example.test'), lookup('enorias@example.test'), parishioner]);
  await as(developer, `select public.mail_admin_save_settings('parohie.example.test', 'platforma', true)`);
});

describe('căsuțe și acces', () => {
  it('tabelele nu sunt accesibile direct, iar fiecare utilizator primește o căsuță internă', async () => {
    await expect(as(parishioner, 'select * from public.mail_messages')).rejects.toThrow(/permission denied/);
    await expect(as(parishioner, 'select * from public.mailboxes')).rejects.toThrow(/permission denied/);
    const boxes = await myMailboxes(parishioner);
    expect(boxes).toEqual([{ mailbox_id: expect.any(String), kind: 'intern', is_owner: true, can_send_external: false, can_broadcast: false }]);
    expect(await myMailboxes(parishioner)).toHaveLength(1);
    await expect(as(null, 'select * from public.mail_my_mailboxes()')).rejects.toThrow();
  });

  it('doar developerul creează căsuțe; căsuța personală cere un preot, iar cea comună membri asignați', async () => {
    await expect(createMailbox(priest, 'preot', 'pr.test', priest)).rejects.toThrow(/Neautorizat/);
    await expect(createMailbox(developer, 'preot', 'enorias', parishioner)).rejects.toThrow(/preot activ/);
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const parish = await createMailbox(developer, 'parohie', 'parohia', null, 'Parohia Test');
    await expect(createMailbox(developer, 'parohie', 'parohia', null, 'Duplicat')).rejects.toThrow(/duplicate|unique/i);

    expect((await myMailboxes(priest)).map((box) => box.kind)).toEqual(['preot']);
    await as(developer, 'select public.mail_admin_set_member($1, $2, true)', [parish, await accountId(secondPriest)]);
    const boxes = await myMailboxes(secondPriest);
    expect(boxes.map((box) => box.mailbox_id)).toContain(parish);
    expect(boxes.find((box) => box.mailbox_id === parish)?.can_send_external).toBe(true);
    await expect(list(parishioner, parish, 'inbox')).rejects.toThrow(/Neautorizat/);
    await expect(list(developer, personal, 'inbox')).rejects.toThrow(/Neautorizat/);
  });
});

describe('mesagerie internă', () => {
  it('enoriașul scrie preotului fără trimitere externă; ambii văd copia proprie, cu același obiect', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const [{ mailbox_id: inbox }] = await myMailboxes(parishioner);
    const recipients = await as<{ mailbox_id: string }>(parishioner, 'select mailbox_id from public.mail_internal_recipients()');
    expect(recipients.map((item) => item.mailbox_id)).toEqual([personal]);

    const sent = await send(parishioner, inbox, { targetMailbox: personal });
    expect(sent.delivery).toBe('intern');
    expect(await list(parishioner, inbox, 'sent')).toEqual([{ id: sent.id, direction: 'trimis', channel: 'intern' }]);
    const received = await list(priest, personal, 'inbox');
    expect(received).toEqual([{ id: sent.recipient_message_id, direction: 'primit', channel: 'intern' }]);
    const keys = await db.query<{ object_key: string }>('select distinct object_key from public.mail_messages');
    expect(keys.rows).toEqual([{ object_key: `mail/${sent.id}` }]);

    await expect(send(parishioner, inbox, { external: 'altcineva@example.test' })).rejects.toThrow(/Neautorizat|Destinatar/);
    await expect(send(parishioner, inbox, { targetProfile: neighbour })).rejects.toThrow(/Destinatar invalid/);
    const [{ mailbox_id: neighbourBox }] = await myMailboxes(neighbour);
    await expect(send(parishioner, inbox, { targetMailbox: neighbourBox })).rejects.toThrow(/Destinatar invalid/);
    await expect(as(neighbour, 'select * from public.mail_get($1)', [sent.recipient_message_id])).rejects.toThrow(/Neautorizat/);
  });

  it('preotul răspunde intern și extern; contactul apare în agendă, iar livrarea externă așteaptă rezultatul', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const [{ mailbox_id: inbox }] = await myMailboxes(parishioner);
    const question = await send(parishioner, inbox, { targetMailbox: personal });

    const resolved = await as<{ profile_id: string; email: string | null }>(priest, 'select profile_id, email from public.mail_resolve_account($1, $2)', [personal, await accountId(parishioner)]);
    expect(resolved[0].profile_id).toBe(parishioner);
    await expect(as(parishioner, 'select * from public.mail_resolve_account($1, $2)', [inbox, await accountId(priest)])).rejects.toThrow(/Neautorizat/);

    const reply = await send(priest, personal, { targetProfile: parishioner, external: 'enorias@example.test', replyTo: question.recipient_message_id });
    expect(reply.delivery).toBe('in_asteptare');
    const thread = await db.query<{ thread_id: string }>('select distinct thread_id from public.mail_messages where mailbox_id = $1', [inbox]);
    expect(thread.rows).toHaveLength(1);

    const contacts = await as<{ account_id: string }>(priest, 'select account_id::text from public.mail_contacts_list($1)', [personal]);
    expect(contacts.map((contact) => Number(contact.account_id))).toEqual([await accountId(parishioner)]);
    await expect(as(parishioner, 'select * from public.mail_contacts_list($1)', [personal])).rejects.toThrow(/Neautorizat/);

    await as(priest, `select public.mail_set_delivery($1, 'acceptat', null)`, [reply.id]);
    await expect(as(priest, `select public.mail_set_delivery($1, 'esuat', null)`, [reply.id])).rejects.toThrow(/s-a schimbat/);
  });

  it('agenda blochează destinatarii externi', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    await send(priest, personal, { external: 'extern@example.test' });
    const [contact] = await as<{ id: string }>(priest, 'select id from public.mail_contacts_list($1)', [personal]);
    await as(priest, `select public.mail_update_contact($1, 'blocheaza', null)`, [contact.id]);
    await expect(send(priest, personal, { external: 'extern@example.test' })).rejects.toThrow(/blocat/);
  });
});

describe('organizare și ștergere', () => {
  it('mută, șterge definitiv doar din Șterse și eliberează obiectul când nu mai este referit', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const [{ mailbox_id: inbox }] = await myMailboxes(parishioner);
    const sent = await send(parishioner, inbox, { targetMailbox: personal });

    expect((await as<{ count: number }>(priest, 'select public.mail_purge($1) as count', [[sent.recipient_message_id]]))[0].count).toBe(0);
    await as(priest, `select public.mail_move($1, 'deleted')`, [[sent.recipient_message_id]]);
    await expect(as(priest, `select public.mail_move($1, 'nu-exista')`, [[sent.recipient_message_id]])).rejects.toThrow(/Folder invalid/);
    await as(priest, 'select public.mail_purge($1)', [[sent.recipient_message_id]]);
    expect(await server('select * from public.mail_trash_claim(10)')).toEqual([]);

    await as(parishioner, `select public.mail_move($1, 'deleted')`, [[sent.id]]);
    await as(parishioner, 'select public.mail_purge($1)', [[sent.id]]);
    const trash = await server<{ mail_trash_claim: string }>('select * from public.mail_trash_claim(10)');
    expect(trash.map((row) => row.mail_trash_claim)).toEqual([`mail/${sent.id}`]);
    await server('select public.mail_trash_done($1)', [[`mail/${sent.id}`]]);
    expect(await server('select * from public.mail_trash_claim(10)')).toEqual([]);
    await expect(as(priest, 'select * from public.mail_trash_claim(10)')).rejects.toThrow(/permission denied/);
  });

  it('folderele personale au nume criptate; ștergerea lor readuce mesajele în Primite', async () => {
    const [{ mailbox_id: inbox }] = await myMailboxes(parishioner);
    await expect(as(parishioner, 'select public.mail_create_folder($1, $2)', [inbox, 'Necriptat'])).rejects.toThrow(/invalid/);
    const [{ id }] = await as<{ id: string }>(parishioner, 'select public.mail_create_folder($1, $2) as id', [inbox, seal('Familie')]);
    expect(id).toMatch(/^f-[0-9a-f]{10}$/);
    await as(parishioner, 'select public.mail_delete_folder($1, $2)', [inbox, id]);
    expect(await as(parishioner, 'select * from public.mail_folders_list($1)', [inbox])).toEqual([]);
  });
});

describe('recepție, redirecționare și anunțuri', () => {
  it('rutează după indexul adresei, deduplică după conținut și refuză expeditorii blocați', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const route = await server<{ mailbox_id: string; contact_status: string | null }>(
      'select mailbox_id, contact_status::text from public.mail_inbound_route($1, $2)', [lookup('pr.test'), lookup('cineva@example.test')],
    );
    expect(route).toEqual([{ mailbox_id: personal, contact_status: null }]);
    await expect(as(priest, 'select * from public.mail_inbound_route($1, $2)', [lookup('pr.test'), lookup('x@example.test')])).rejects.toThrow(/permission denied/);

    const ingest = async () => {
      const id = randomUUID();
      return (await server<{ id: string | null }>(
        `select public.mail_ingest($1, $2, $3, 100, false, $4, null, $5, $6, '<a@example.test>', null, $7, 'inbox') as id`,
        [personal, id, `mail/${id}`, seal('Salut'), seal('cineva@example.test'), lookup('cineva@example.test'), 'a'.repeat(64)],
      ))[0].id;
    };
    expect(await ingest()).toBeTruthy();
    expect(await ingest()).toBeNull();
    expect(await list(priest, personal, 'inbox')).toHaveLength(1);

    const [contact] = await as<{ id: string }>(priest, 'select id from public.mail_contacts_list($1)', [personal]);
    await as(priest, `select public.mail_update_contact($1, 'blocheaza', null)`, [contact.id]);
    const blocked = await server<{ contact_status: string }>('select contact_status::text from public.mail_inbound_route($1, $2)', [lookup('pr.test'), lookup('cineva@example.test')]);
    expect(blocked[0].contact_status).toBe('blocat');

    await as(developer, `select public.mail_admin_save_settings('parohie.example.test', 'platforma', false)`);
    expect(await server('select * from public.mail_inbound_route($1, $2)', [lookup('pr.test'), lookup('x@example.test')])).toEqual([]);
  });

  it('redirecționarea și trimiterea din adresa privată cer confirmarea developerului', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    await expect(as(secondPriest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('x@gmail.test'), lookup('x@gmail.test')])).rejects.toThrow(/Neautorizat/);
    await as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('pr@gmail.test'), lookup('pr@gmail.test')]);
    const unverified = await server<{ forward_addresses: string[] }>('select forward_addresses from public.mail_inbound_route($1, null)', [lookup('pr.test')]);
    expect(unverified[0].forward_addresses).toEqual([]);
    expect(await server('select * from public.mail_relay_sender($1)', [lookup('pr@gmail.test')])).toEqual([]);

    await as(developer, 'select public.mail_admin_update_mailbox($1, null, true)', [personal]);
    const verified = await server<{ forward_addresses: string[] }>('select forward_addresses from public.mail_inbound_route($1, null)', [lookup('pr.test')]);
    expect(verified[0].forward_addresses).toEqual([seal('pr@gmail.test')]);
    const relay = await server<{ mailbox_id: string; kind: string; owner_profile_id: string }>('select mailbox_id, kind::text, owner_profile_id from public.mail_relay_sender($1)', [lookup('pr@gmail.test')]);
    expect(relay).toEqual([{ mailbox_id: personal, kind: 'preot', owner_profile_id: priest }]);

    await as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('alt@gmail.test'), lookup('alt@gmail.test')]);
    expect(await server('select * from public.mail_relay_sender($1)', [lookup('alt@gmail.test')])).toEqual([]);
  });

  it('căsuța comună are mai multe adrese de redirecționare, distincte de ale preoților; din ele se trimite în numele ei', async () => {
    const parish = await createMailbox(developer, 'parohie', 'parohia', null, 'Parohia Test');
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    await as(developer, 'select public.mail_admin_set_member($1, $2, true)', [parish, await accountId(secondPriest)]);
    await as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('pr@gmail.test'), lookup('pr@gmail.test')]);
    await db.query('update public.profiles set email = $1, email_lookup = $2 where id = $3', [seal('doi@example.test'), lookup('doi@example.test'), secondPriest]);
    const add = (actor: string, address: string) =>
      as<{ id: string }>(actor, 'select public.mail_add_forward($1, $2, $3) as id', [parish, seal(address), lookup(address)]);

    await expect(add(parishioner, 'x@example.test')).rejects.toThrow(/Neautorizat/);
    await expect(add(developer, 'pr@gmail.test')).rejects.toThrow(/folosită/);
    await expect(add(developer, 'doi@example.test')).rejects.toThrow(/folosită/);
    await add(developer, 'secretariat@example.test');
    await add(secondPriest, 'birou@example.test');
    await expect(add(secondPriest, 'birou@example.test')).rejects.toThrow(/folosită/);
    await expect(as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('birou@example.test'), lookup('birou@example.test')])).rejects.toThrow(/căsuța parohiei/);

    const listed = await as<{ forward_id: string; address: string; verified: boolean }>(secondPriest, 'select forward_id, address, verified from public.mail_forwards_list($1)', [parish]);
    expect(listed.map((row) => [row.address, row.verified])).toEqual([[seal('secretariat@example.test'), true], [seal('birou@example.test'), false]]);
    await expect(as(priest, 'select * from public.mail_forwards_list($1)', [parish])).rejects.toThrow(/Neautorizat/);

    const route = await server<{ forward_addresses: string[] }>('select forward_addresses from public.mail_inbound_route($1, null)', [lookup('parohia')]);
    expect(route[0].forward_addresses).toEqual([seal('secretariat@example.test')]);
    expect(await server('select * from public.mail_relay_sender($1)', [lookup('birou@example.test')])).toEqual([]);
    await as(developer, 'select public.mail_admin_mark_verified($1)', [[lookup('birou@example.test')]]);
    const relay = await server<{ mailbox_id: string; kind: string; owner_profile_id: string | null; mailbox_name: string }>(
      'select mailbox_id, kind::text, owner_profile_id, mailbox_name from public.mail_relay_sender($1)', [lookup('birou@example.test')],
    );
    expect(relay).toEqual([{ mailbox_id: parish, kind: 'parohie', owner_profile_id: null, mailbox_name: 'Parohia Test' }]);

    const sendAs = (mailbox: string) => {
      const id = randomUUID();
      return server<{ delivery: string }>(
        `select delivery::text from public.mail_record_send_as(null, $1, $2, $3, 10, false, $4, $5, null, $6, $7, null, null, true, $8, null, null)`,
        [mailbox, id, `mail/${id}`, seal('Răspuns'), seal('Parohia Test'), seal('cineva@example.test'), lookup('cineva@example.test'), `<${id}@example.test>`],
      );
    };
    expect(await sendAs(parish)).toEqual([{ delivery: 'in_asteptare' }]);
    await expect(sendAs(personal)).rejects.toThrow(/Neautorizat/);
    await expect(as(parishioner, 'select * from public.mail_record_send_as(null, $1, $2, $3, 10, false, $4, $5, null, null, null, null, null, false, null, null, null)', [
      parish, randomUUID(), 'mail/x', seal('x'), seal('x'),
    ])).rejects.toThrow(/permission denied/);

    const [{ forward_id: removed }] = listed.slice(-1);
    await as(secondPriest, 'select public.mail_remove_forward($1)', [removed]);
    expect(await as(developer, 'select * from public.mail_admin_forwards()')).toHaveLength(1);
  });

  it('registrul arată toate adresele; dezactivarea developerului are prioritate față de titular și Cloudflare', async () => {
    const parish = await createMailbox(developer, 'parohie', 'parohia', null, 'Parohia Test');
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    await as(developer, 'select public.mail_admin_set_member($1, $2, true)', [parish, await accountId(secondPriest)]);
    await as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('pr@gmail.test'), lookup('pr@gmail.test')]);
    const [{ id: forward }] = await as<{ id: string }>(developer, 'select public.mail_add_forward($1, $2, $3) as id', [parish, seal('birou@example.test'), lookup('birou@example.test')]);
    await expect(as(priest, 'select * from public.mail_admin_forward_registry()')).rejects.toThrow(/Neautorizat/);

    const registry = () => as<{ source: string; forward_id: string | null; address: string; added_by_developer: boolean; owner_enabled: boolean; verified: boolean; blocked: boolean }>(
      developer, 'select source::text, forward_id, address, added_by_developer, owner_enabled, verified, blocked from public.mail_admin_forward_registry()',
    );
    expect(await registry()).toEqual([
      { source: 'parohie', forward_id: forward, address: seal('birou@example.test'), added_by_developer: true, owner_enabled: true, verified: true, blocked: false },
      { source: 'preot', forward_id: null, address: seal('pr@gmail.test'), added_by_developer: false, owner_enabled: true, verified: false, blocked: false },
    ]);

    const routeOf = async (local: string) => (await server<{ forward_addresses: string[] }>('select forward_addresses from public.mail_inbound_route($1, null)', [lookup(local)]))[0].forward_addresses;
    await as(developer, 'select public.mail_admin_set_forward_state($1, null, true)', [personal]);
    expect(await routeOf('pr.test')).toEqual([seal('pr@gmail.test')]);

    await as(developer, 'select public.mail_admin_set_forward_state(null, $1, false)', [forward]);
    await as(developer, 'select public.mail_admin_set_forward_state($1, null, false)', [personal]);
    expect(await routeOf('parohia')).toEqual([]);
    expect(await routeOf('pr.test')).toEqual([]);
    expect(await server('select * from public.mail_relay_sender($1)', [lookup('birou@example.test')])).toEqual([]);
    expect(await server('select * from public.mail_relay_sender($1)', [lookup('pr@gmail.test')])).toEqual([]);
    const [mine] = await as<{ forward_verified: boolean }>(priest, `select forward_verified from public.mail_my_mailboxes() where kind = 'preot'`);
    expect(mine.forward_verified).toBe(false);

    // Titularul nu poate ocoli blocarea: nici eliminând și adăugând din nou adresa, nici prin verificarea Cloudflare.
    await as(secondPriest, 'select public.mail_remove_forward($1)', [forward]);
    await as(secondPriest, 'select public.mail_add_forward($1, $2, $3)', [parish, seal('birou@example.test'), lookup('birou@example.test')]);
    await as(priest, 'select public.mail_set_forwarding($1, true, $2, $3)', [personal, seal('pr@gmail.test'), lookup('pr@gmail.test')]);
    await as(developer, 'select public.mail_admin_mark_verified($1)', [[lookup('birou@example.test'), lookup('pr@gmail.test')]]);
    expect(await routeOf('parohia')).toEqual([]);
    expect(await routeOf('pr.test')).toEqual([]);
    expect((await registry()).every((row) => row.blocked)).toBe(true);

    await as(developer, 'select public.mail_admin_set_forward_state($1, null, true)', [personal]);
    expect(await routeOf('pr.test')).toEqual([seal('pr@gmail.test')]);
    const [{ forward_id: again }] = (await registry()).filter((row) => row.source === 'parohie');
    await as(developer, 'select public.mail_remove_forward($1)', [again]);
    await as(secondPriest, 'select public.mail_add_forward($1, $2, $3)', [parish, seal('birou@example.test'), lookup('birou@example.test')]);
    expect((await registry()).find((row) => row.source === 'parohie')).toMatchObject({ verified: false, blocked: false });
  });

  it('primirea din exterior se oprește pe adresă; adresele noi primesc implicit', async () => {
    const personal = await createMailbox(developer, 'preot', 'pr.test', priest);
    const routed = async () => (await server('select mailbox_id from public.mail_inbound_route($1, null)', [lookup('pr.test')])).length;
    const relay = async () => (await server<{ relay_receive: boolean }>('select relay_receive from public.mail_inbound_settings()'))[0].relay_receive;
    expect(await routed()).toBe(1);
    expect(await relay()).toBe(true);
    await expect(as(priest, 'select public.mail_admin_set_receive($1, false)', [personal])).rejects.toThrow(/Neautorizat/);

    await as(developer, 'select public.mail_admin_set_receive($1, false)', [personal]);
    await as(developer, 'select public.mail_admin_set_receive(null, false)');
    expect(await routed()).toBe(0);
    expect(await relay()).toBe(false);
    const [box] = await as<{ receive_external: boolean }>(developer, 'select receive_external from public.mail_admin_mailboxes() where mailbox_id = $1', [personal]);
    expect(box.receive_external).toBe(false);

    await as(developer, 'select public.mail_admin_set_receive($1, true)', [personal]);
    expect(await routed()).toBe(1);
    await expect(as(priest, 'select public.mail_routing_integration()')).rejects.toThrow(/permission denied/);
  });

  it('preotul își alege o singură dată adresa personală; developerul o poate modifica', async () => {
    const info = (actor: string) => as<{ can_claim: boolean; domain: string; relay_local: string }>(actor, 'select * from public.mail_address_claim_info()');
    const claim = (actor: string, local: string) => as<{ id: string }>(actor, 'select public.mail_claim_address($1, $2) as id', [seal(local), lookup(local)]);
    expect(await info(priest)).toEqual([{ can_claim: true, domain: 'parohie.example.test', relay_local: 'platforma' }]);
    expect((await info(parishioner))[0].can_claim).toBe(false);
    await expect(claim(parishioner, 'enorias')).rejects.toThrow(/Neautorizat/);

    await createMailbox(developer, 'preot', 'pr.doi', secondPriest);
    expect((await info(secondPriest))[0].can_claim).toBe(false);
    await expect(claim(priest, 'pr.doi')).rejects.toThrow(/duplicate key/);
    const [{ id: box }] = await claim(priest, 'pr.test');
    expect((await info(priest))[0].can_claim).toBe(false);
    await expect(claim(priest, 'pr.altul')).rejects.toThrow(/Neautorizat/);
    expect((await myMailboxes(priest)).find((row) => row.kind === 'preot')).toMatchObject({ mailbox_id: box, can_send_external: true });

    await expect(as(priest, 'select public.mail_admin_set_address($1, $2, $3)', [box, seal('pr.nou'), lookup('pr.nou')])).rejects.toThrow(/Neautorizat/);
    await as(developer, 'select public.mail_admin_set_address($1, $2, $3)', [box, seal('pr.nou'), lookup('pr.nou')]);
    expect(await server('select mailbox_id from public.mail_inbound_route($1, null)', [lookup('pr.nou')])).toEqual([{ mailbox_id: box }]);
    expect(await server('select mailbox_id from public.mail_inbound_route($1, null)', [lookup('pr.test')])).toEqual([]);
  });

  it('anunțul cere `corespondenta.anunturi`, ajunge în căsuța fiecăruia și pune în coadă trimiterile externe', async () => {
    const parish = await createMailbox(developer, 'parohie', 'parohia', null, 'Parohia Test');
    await as(developer, 'select public.mail_admin_set_member($1, $2, true)', [parish, await accountId(priest)]);
    const broadcast = async (actor: string) => {
      const id = randomUUID();
      return (await as<{ recipients: number; external_recipients: number }>(
        actor,
        'select * from public.mail_record_broadcast($1, $2, $3, 50, false, $4, $5, $6, true, $7)',
        [parish, id, `mail/${id}`, seal('Anunț'), seal('Parohia Test'), seal('Toți enoriașii'), `<${id}@example.test>`],
      ))[0];
    };
    await expect(broadcast(priest)).rejects.toThrow(/Neautorizat/);
    await db.query(`update public.profiles set is_admin = true where id = $1`, [priest]);
    const result = await broadcast(priest);
    expect(result).toEqual({ recipients: 4, external_recipients: 1 });
    const [{ mailbox_id: inbox }] = await myMailboxes(neighbour);
    expect(await list(neighbour, inbox, 'inbox')).toEqual([{ id: expect.any(String), direction: 'primit', channel: 'anunt' }]);

    const claimed = await server<{ recipient_email: string }>('select recipient_email from public.mail_outbox_claim(10)');
    expect(claimed.map((row) => row.recipient_email)).toEqual([seal('enorias@example.test')]);
    expect(await server('select * from public.mail_outbox_claim(10)')).toEqual([]);
  });
});
