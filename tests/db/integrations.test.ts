import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asServer, asUser, createTestDatabase, createUser } from './harness';

const ciphertext = 'v1.AAAAAAAAAAAAAAAA.AA==';
let db: PGlite;
let developer: string;
let admin: string;
let parishioner: string;

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator Integrări');
  admin = await createUser(db, 'Preot Administrator Integrări');
  parishioner = await createUser(db, 'Enoriaș Integrări');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query("update public.profiles set role = 'preot', is_admin = true where id = $1", [admin]);
});

function as<T extends Record<string, unknown> = Record<string, unknown>>(
  profileId: string | null,
  sql: string,
  params: unknown[] = [],
) {
  return asUser(db, profileId, (tx) => tx.query<T>(sql, params));
}

describe('configurări integrări', () => {
  it('păstrează tabelul inaccesibil direct și permite developerului administrarea setărilor', async () => {
    await expect(as(parishioner, 'select * from public.integration_configs')).rejects.toThrow();
    await expect(as(parishioner,
      'select public.set_integration_config($1, true, $2)', ['oauth.google', ciphertext],
    )).rejects.toThrow(/Neautorizat/);

    const { rows } = await as<{ key: string; enabled: boolean; configured: boolean }>(
      developer,
      'select * from public.developer_integration_configs()',
    );
    expect(rows).toHaveLength(10);
    expect(rows.filter((row) => row.enabled || row.configured).map((row) => row.key)).toEqual(['mail_storage.r2_binding']);

    await as(developer,
      'select public.set_integration_config($1, true, $2)', ['oauth.google', ciphertext],
    );
    const providers = await as<{ provider: string }>(null, 'select * from public.enabled_oauth_providers()');
    expect(providers.rows).toEqual([{ provider: 'google' }]);
    const encrypted = await as<{ get_integration_config: string }>(
      developer,
      'select public.get_integration_config($1)',
      ['oauth.google'],
    );
    expect(encrypted.rows[0].get_integration_config).toBe(ciphertext);
    await expect(as(parishioner,
      'select public.get_integration_config($1)', ['oauth.google'],
    )).rejects.toThrow(/Neautorizat/);

    await as(developer,
      'select public.set_integration_enabled($1, false)', ['oauth.google'],
    );
    expect((await as<{ provider: string }>(null, 'select * from public.enabled_oauth_providers()')).rows).toEqual([]);
  });

  it('permite citirea configurației Brevo doar pentru utilizatori care pot invita', async () => {
    await as(developer,
      'select public.set_integration_config($1, true, $2)', ['email.brevo', ciphertext],
    );
    await expect(as(parishioner,
      'select public.get_integration_config($1)', ['email.brevo'],
    )).rejects.toThrow(/Neautorizat/);

    const result = await as<{ get_integration_config: string }>(
      admin,
      'select public.get_integration_config($1)',
      ['email.brevo'],
    );
    expect(result.rows[0].get_integration_config).toBe(ciphertext);

    await as(developer,
      'select public.set_integration_enabled($1, false)', ['email.brevo'],
    );
    const disabled = await as<{ get_integration_config: string | null }>(
      admin,
      'select public.get_integration_config($1)',
      ['email.brevo'],
    );
    expect(disabled.rows[0].get_integration_config).toBeNull();
  });

  it('configurația e-mailului activ este disponibilă doar serverului', async () => {
    const active = () => asServer(db, async (tx) => (await tx.query('select * from public.active_email_integration()')).rows);
    expect(await active()).toEqual([]);
    await as(developer, 'select public.set_integration_config($1, true, $2)', ['email.brevo', ciphertext]);
    expect(await active()).toEqual([{ key: 'email.brevo', encrypted_config: ciphertext }]);
    for (const actor of [null, parishioner, developer]) {
      await expect(as(actor, 'select * from public.active_email_integration()')).rejects.toThrow();
    }
    await as(developer, 'select public.set_integration_enabled($1, false)', ['email.brevo']);
    expect(await active()).toEqual([]);
  });

  it('un singur furnizor de e-mail activ; stocarea .eml are un adaptor principal', async () => {
    const active = () => asServer(db, async (tx) => (await tx.query<{ key: string }>('select key from public.active_email_integration()')).rows);
    await as(developer, 'select public.set_integration_config($1, true, $2)', ['email.brevo', ciphertext]);
    await as(developer, 'select public.set_integration_config($1, false, $2)', ['email.cloudflare', ciphertext]);
    await as(developer, 'select public.set_integration_enabled($1, true)', ['email.cloudflare']);
    const enabled = await as<{ key: string }>(developer, "select key from public.developer_integration_configs() where enabled and key like 'email.%'");
    expect(enabled.rows).toEqual([{ key: 'email.cloudflare' }]);
    expect(await active()).toEqual([{ key: 'email.cloudflare' }]);

    const adapters = () => asServer(db, async (tx) =>
      (await tx.query<{ key: string; is_primary: boolean }>('select key, is_primary from public.mail_storage_adapters()')).rows);
    expect(await adapters()).toEqual([{ key: 'mail_storage.r2_binding', is_primary: true }]);
    await as(developer, 'select public.set_integration_config($1, true, $2)', ['mail_storage.s3', ciphertext]);
    await as(developer, `select public.mail_admin_save_adapters(null, 'mail_storage.s3')`);
    expect(await adapters()).toEqual([
      { key: 'mail_storage.s3', is_primary: true },
      { key: 'mail_storage.r2_binding', is_primary: false },
    ]);
    await expect(as(developer, `select public.mail_admin_save_adapters('altceva', null)`)).rejects.toThrow(/invalidă/);
    await expect(as(admin, `select public.mail_admin_save_adapters('direct', null)`)).rejects.toThrow(/Neautorizat/);
    await expect(as(developer, 'select * from public.mail_storage_adapters()')).rejects.toThrow();

    await as(developer, 'select public.set_integration_enabled($1, false)', ['mail_storage.r2_binding']);
    await as(developer, 'select public.set_integration_enabled($1, true)', ['mail_storage.r2_binding']);
    expect((await adapters()).map((row) => row.key)).toEqual(['mail_storage.s3', 'mail_storage.r2_binding']);
  });

  it('nu permite activarea fără setare și șterge configurarea fără a dezvălui valorile', async () => {
    await expect(as(developer,
      'select public.set_integration_enabled($1, true)', ['storage.r2'],
    )).rejects.toThrow(/configurată înainte de activare/);
    await as(developer,
      'select public.set_integration_config($1, true, $2)', ['storage.r2', ciphertext],
    );
    await as(developer, 'select public.clear_integration_config($1)', ['storage.r2']);
    const { rows } = await as<{ configured: boolean; enabled: boolean }>(
      developer,
      "select configured, enabled from public.developer_integration_configs() where key = 'storage.r2'",
    );
    expect(rows[0]).toEqual({ configured: false, enabled: false });
  });
});