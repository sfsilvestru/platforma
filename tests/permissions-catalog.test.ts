import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_FUNCTIONS } from '../src/lib/permissions/catalog';
import { SECTIONS, requiredFunctions } from '../src/lib/permissions/routes';

// Garantează că orice funcție nouă este documentată și introdusă în baza de date (vezi AGENTS.md).
const ROOT = join(import.meta.dirname, '..');
const DOCS = join(ROOT, 'docs', 'permisiuni');
const ROLE_FILES = ['enorias.md', 'moderator.md', 'preot.md', 'administrator.md', 'developer.md'];
// Cheile sunt căutate doar în prima coloană a tabelelor Markdown: "| `cheie` | ...".
const KEY_RE = /^\|\s*`([a-z0-9_]+(?:\.[a-z0-9_]+)+)`\s*\|/gm;

const read = (file: string) => readFileSync(join(DOCS, file), 'utf8');
const keysIn = (text: string) => new Set([...text.matchAll(KEY_RE)].map((m) => m[1]));
const catalogKeys = new Set(APP_FUNCTIONS.map((f) => f.key));
const migrations = readdirSync(join(ROOT, 'supabase', 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .map((f) => readFileSync(join(ROOT, 'supabase', 'migrations', f), 'utf8'))
  .join('\n');

describe('catalogul de funcții', () => {
  it('are chei unice', () => {
    expect(catalogKeys.size).toBe(APP_FUNCTIONS.length);
  });

  it.each(APP_FUNCTIONS.map((f) => f.key))('%s este documentată în functii.md', (key) => {
    expect(keysIn(read('functii.md'))).toContain(key);
  });

  it.each(APP_FUNCTIONS.map((f) => f.key))('%s este inserată într-o migrare', (key) => {
    expect(migrations).toContain(`'${key}'`);
  });

  it('functii.md nu documentează funcții inexistente', () => {
    for (const key of keysIn(read('functii.md'))) expect(catalogKeys).toContain(key);
  });

  it.each(ROLE_FILES)('%s există și menționează doar funcții din catalog', (file) => {
    const keys = keysIn(read(file));
    expect(keys.size).toBeGreaterThan(0);
    for (const key of keys) expect(catalogKeys).toContain(key);
  });

  it('fiecare funcție apare în cel puțin un fișier de rol', () => {
    const documented = new Set(ROLE_FILES.flatMap((file) => [...keysIn(read(file))]));
    for (const key of catalogKeys) expect(documented).toContain(key);
  });

  it('rutele protejate folosesc funcții din catalog', () => {
    for (const section of SECTIONS) {
      for (const key of requiredFunctions(section)) expect(catalogKeys).toContain(key);
    }
  });
});
