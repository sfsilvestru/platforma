import { describe, expect, it } from 'vitest';
import { parseArgs, parseEnvFile, validateTarget } from '../scripts/lib/db-target.mjs';

const REF = 'abcdefghijklmnopqrst';
const POOLER = `postgresql://postgres.${REF}:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`;
const DIRECT = `postgresql://postgres:[YOUR-PASSWORD]@db.${REF}.supabase.co:5432/postgres`;

describe('parseArgs', () => {
  it('acceptă doar mediile permise și --dry-run', () => {
    expect(parseArgs(['staging'])).toEqual({ environment: 'staging', dryRun: false });
    expect(parseArgs(['production', '--dry-run'])).toEqual({ environment: 'production', dryRun: true });
    expect(() => parseArgs([])).toThrow(/Mediu invalid/);
    expect(() => parseArgs(['local'])).toThrow(/Mediu invalid/);
    expect(() => parseArgs(['staging', '--include-seed'])).toThrow(/necunoscute/);
  });
});

describe('parseEnvFile', () => {
  it('citește perechi cheie=valoare și ignoră comentariile', () => {
    expect(parseEnvFile(`# comentariu\nA=1\nB="doi"\n\nC=x=y`)).toEqual({ A: '1', B: 'doi', C: 'x=y' });
    expect(() => parseEnvFile('fara-egal')).toThrow();
  });
});

describe('validateTarget', () => {
  it('acceptă Session pooler și elimină marcajul parolei', () => {
    const target = validateTarget({ SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER });
    expect(target.mode).toBe('session-pooler');
    expect(target.urlWithoutPassword).toBe(
      `postgresql://postgres.${REF}@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`,
    );
  });

  it('acceptă conexiunea directă', () => {
    const target = validateTarget({ SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: DIRECT });
    expect(target).toMatchObject({ mode: 'direct', host: `db.${REF}.supabase.co`, port: 5432 });
  });

  it.each([
    ['referință invalidă', { SUPABASE_PROJECT_REF: 'scurt', SUPABASE_DB_URL: POOLER }],
    ['parolă reală în URL', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace('[YOUR-PASSWORD]', 'secret') }],
    ['marcaj dublu', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `${POOLER}?x=[YOUR-PASSWORD]` }],
    ['altă referință', { SUPABASE_PROJECT_REF: 'zzzzzzzzzzzzzzzzzzzz', SUPABASE_DB_URL: POOLER }],
    ['gazdă străină', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `postgresql://postgres.${REF}:[YOUR-PASSWORD]@evil.example.com:5432/postgres` }],
    ['sufix înșelător', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `postgresql://postgres.${REF}:[YOUR-PASSWORD]@x.pooler.supabase.com.evil.example:5432/postgres` }],
    ['Transaction pooler', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace(':5432', ':6543') }],
    ['protocol greșit', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace('postgresql:', 'https:') }],
  ])('respinge: %s', (_label, values) => {
    expect(() => validateTarget(values)).toThrow();
  });
});
