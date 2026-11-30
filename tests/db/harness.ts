import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', '..', 'supabase', 'migrations');

// Simulare minimă a schemei `auth` și a rolurilor Supabase, suficientă pentru RLS și RPC.
const SUPABASE_SHIM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    phone text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated;
`;

export async function createTestDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_SHIM);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return db;
}

/** Index de căutare fictiv (în aplicație: HMAC cu cheia Workerului). */
export function lookup(value: string): string {
  return createHash('sha256').update(value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex');
}

/** Valoare în formatul criptat `pd1.` (conținut fictiv, reversibil doar în teste). */
export function seal(value: string): string {
  return `pd1.${Buffer.from(value).toString('base64url')}.dGVzdA`;
}

/** Creează un profil legat de un cont tehnic de autentificare; întoarce ID-ul profilului. */
export async function createUser(db: PGlite, displayName: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `with u as (insert into auth.users default values returning id)
     insert into public.profiles (display_name, display_name_lookup, auth_user_id) select $1, $2, id from u returning id`,
    [displayName, lookup(displayName)],
  );
  return rows[0].id;
}

export async function asServer<T>(db: PGlite, fn: (tx: PGlite) => Promise<T>): Promise<T> {
  await db.exec('set role service_role');
  try {
    return await fn(db);
  } finally {
    await db.exec('reset role');
  }
}

/** Rulează `fn` ca profilul dat (sau anonim, dacă `profileId` este null). */
export async function asUser<T>(db: PGlite, profileId: string | null, fn: (tx: PGlite) => Promise<T>): Promise<T> {
  let authUserId = '';
  if (profileId) {
    const { rows } = await db.query<{ auth_user_id: string }>(
      'select auth_user_id from public.profiles where id = $1',
      [profileId],
    );
    authUserId = rows[0]?.auth_user_id ?? '';
  }
  await db.exec(profileId ? 'set role authenticated' : 'set role anon');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [authUserId]);
  try {
    return await fn(db);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}
