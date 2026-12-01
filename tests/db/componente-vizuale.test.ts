import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser } from './harness';
import { UI_COMPONENTS } from '../../src/lib/ui/components';

let db: PGlite;
let developer: string;
let admin: string;

async function hiddenKeys(profileId: string | null): Promise<string[]> {
  return asUser(db, profileId, async (tx) =>
    (await tx.query<{ key: string }>('select key from public.ui_components where not visible order by key')).rows.map((r) => r.key),
  );
}

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator');
  admin = await createUser(db, 'Pr. Test Unu');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
  await db.query(`update public.profiles set role = 'preot', is_admin = true where id = $1`, [admin]);
});

describe('componente vizuale', () => {
  it('baza de date conține exact componentele din catalogul aplicației, toate afișate', async () => {
    const { rows } = await db.query<{ key: string; visible: boolean }>('select key, visible from public.ui_components');
    expect(rows.map((r) => r.key).sort()).toEqual(UI_COMPONENTS.map((c) => c.key).sort());
    expect(rows.every((r) => r.visible)).toBe(true);
  });

  it('developerul ascunde și reafișează o componentă; starea este vizibilă și anonim', async () => {
    await asUser(db, developer, (tx) => tx.query(`select public.set_ui_component_visible('nota_date.autentificare', false)`));
    expect(await hiddenKeys(null)).toEqual(['nota_date.autentificare']);
    expect(await hiddenKeys(admin)).toEqual(['nota_date.autentificare']);

    await asUser(db, developer, (tx) => tx.query(`select public.set_ui_component_visible('nota_date.autentificare', true)`));
    expect(await hiddenKeys(null)).toEqual([]);
  });

  it('refuză cheile inexistente și utilizatorii care nu sunt developeri', async () => {
    await expect(
      asUser(db, developer, (tx) => tx.query(`select public.set_ui_component_visible('antet.inexistent', false)`)),
    ).rejects.toThrow(/inexistent/);
    await expect(
      asUser(db, admin, (tx) => tx.query(`select public.set_ui_component_visible('antet.avizier', false)`)),
    ).rejects.toThrow(/Neautorizat/);
    await expect(
      asUser(db, admin, (tx) => tx.query(`update public.ui_components set visible = false`)),
    ).rejects.toThrow();
    expect(await hiddenKeys(null)).toEqual([]);
  });
});
