import { beforeEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, createTestDatabase, createUser } from './harness';

let db: PGlite;
let developer: string;
let parishioner: string;

beforeEach(async () => {
  db = await createTestDatabase();
  developer = await createUser(db, 'Dezvoltator Conținut');
  parishioner = await createUser(db, 'Enoriaș Conținut');
  await db.query('update public.profiles set is_developer = true where id = $1', [developer]);
});

const as = async (actor: string | null, sql: string, params: unknown[] = []) =>
  (await asUser(db, actor, (tx) => tx.query(sql, params))).rows;

describe('conținut editabil', () => {
  it('permite citirea textelor de bun venit și editarea lor doar de developer', async () => {
    const keys = ['bun_venit.descriere', 'bun_venit.instalare'];
    const initial = await as(parishioner, 'select key, body from public.app_content_get($1)', [keys]) as { key: string; body: string }[];
    expect(initial).toHaveLength(2);
    expect(initial.every((row) => typeof row.body === 'string' && row.body.length > 0)).toBe(true);
    await expect(as(parishioner, 'select public.set_app_content($1, $2)', [keys[0], 'Text']))
      .rejects.toThrow(/Neautorizat/);
    await as(developer, 'select public.set_app_content($1, $2)', [keys[1], '**Text nou**']);
    expect(await as(parishioner, 'select key, body from public.app_content_get($1)', [[keys[1]]]))
      .toEqual([{ key: keys[1], body: '**Text nou**' }]);
  });

  it('doar developerul salvează, orice utilizator autentificat citește', async () => {
    await as(developer, 'select public.set_app_content($1, $2)', ['rugaciuni.inainte_spovedanie', '# Rugăciune\nText']);
    await expect(as(parishioner, 'select public.set_app_content($1, $2)', ['rugaciuni.inainte_spovedanie', 'x']))
      .rejects.toThrow(/Neautorizat/);
    await expect(as(developer, 'select public.set_app_content($1, $2)', ['necunoscut.cheie', 'x']))
      .rejects.toThrow(/inexistent/);

    expect(await as(parishioner, 'select key, body from public.app_content_get($1)', [['rugaciuni.inainte_spovedanie', 'rugaciuni.dupa_spovedanie']]))
      .toEqual([
        { key: 'rugaciuni.dupa_spovedanie', body: '' },
        { key: 'rugaciuni.inainte_spovedanie', body: '# Rugăciune\nText' },
      ]);
    await expect(as(null, 'select * from public.app_content_get($1)', [['rugaciuni.dupa_spovedanie']])).rejects.toThrow();
  });

  it('expune public numai nota de informare', async () => {
    const rows = await as(null, 'select public.privacy_notice_content() as privacy_notice_content') as { privacy_notice_content: string }[];
    const [{ privacy_notice_content: notice }] = rows;
    expect(notice).toContain('Notă de informare privind prelucrarea datelor personale');
    await expect(as(null, 'select * from public.app_content_get($1)', [['nota_date.personal']])).rejects.toThrow();
  });
});
