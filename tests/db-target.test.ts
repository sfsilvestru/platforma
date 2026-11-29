import { describe, expect, it } from 'vitest';
import { caCertPath, parseArgs, parseEnvFile, sessionPoolerTarget, validateTarget } from '../scripts/lib/db-target.mjs';
import { candidatePoolerHosts, findSessionPooler } from '../scripts/lib/pooler-discovery.mjs';

const REF = 'abcdefghijklmnopqrst';
const POOLER = `postgresql://postgres.${REF}:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`;
const DIRECT = `postgresql://postgres:[YOUR-PASSWORD]@db.${REF}.supabase.co:5432/postgres`;

describe('parseArgs', () => {
  it('acceptă doar mediile permise și --dry-run', () => {
    expect(parseArgs(['staging'])).toMatchObject({ environment: 'staging', dryRun: false });
    expect(parseArgs(['production', '--dry-run'])).toMatchObject({ environment: 'production', dryRun: true });
    expect(() => parseArgs([])).toThrow(/Mediu invalid/);
    expect(() => parseArgs(['local'])).toThrow(/Mediu invalid/);
    expect(() => parseArgs(['staging', '--include-seed'])).toThrow(/necunoscute/);
  });

  it('tratează `npm run ... --dry-run` (fără `--`) tot ca previzualizare', () => {
    expect(parseArgs(['staging'], { npm_config_dry_run: 'true' })).toEqual({
      environment: 'staging',
      dryRun: true,
      viaNpmConfig: true,
    });
    expect(parseArgs(['staging'], {})).toMatchObject({ dryRun: false, viaNpmConfig: false });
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

  it('acceptă URL-ul exact așa cum este copiat din consola Supabase', () => {
    const copied = `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.${REF}.supabase.co:5432/postgres`;
    const target = validateTarget({ SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: copied });
    expect(target.urlWithoutPassword).toBe(`postgresql://postgres@db.${REF}.supabase.co:5432/postgres`);
  });

  it.each([
    ['referință invalidă', { SUPABASE_PROJECT_REF: 'scurt', SUPABASE_DB_URL: POOLER }],
    ['parolă reală în URL', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace('[YOUR-PASSWORD]', 'secret') }],
    ['marcaj dublu', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `${POOLER}?x=[YOUR-PASSWORD]` }],
    ['marcaje amestecate', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `${POOLER}?x=[YOUR-DATABASE-PASSWORD]` }],
    ['marcaj în afara parolei', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `postgresql://postgres:secret@db.${REF}.supabase.co:5432/[YOUR-DATABASE-PASSWORD]` }],
    ['altă referință', { SUPABASE_PROJECT_REF: 'zzzzzzzzzzzzzzzzzzzz', SUPABASE_DB_URL: POOLER }],
    ['gazdă străină', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `postgresql://postgres.${REF}:[YOUR-PASSWORD]@evil.example.com:5432/postgres` }],
    ['sufix înșelător', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: `postgresql://postgres.${REF}:[YOUR-PASSWORD]@x.pooler.supabase.com.evil.example:5432/postgres` }],
    ['Transaction pooler', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace(':5432', ':6543') }],
    ['protocol greșit', { SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: POOLER.replace('postgresql:', 'https:') }],
  ])('respinge: %s', (_label, values) => {
    expect(() => validateTarget(values)).toThrow();
  });
});

describe('Session pooler', () => {
  it('redirecționează conexiunea directă către pooler, cu utilizatorul proiectului', () => {
    const direct = validateTarget({ SUPABASE_PROJECT_REF: REF, SUPABASE_DB_URL: DIRECT });
    const pooled = sessionPoolerTarget(direct, 'aws-1-eu-central-1.pooler.supabase.com');
    expect(pooled).toMatchObject({ mode: 'session-pooler', port: 5432, ref: REF });
    expect(pooled.urlWithoutPassword).toBe(
      `postgresql://postgres.${REF}@aws-1-eu-central-1.pooler.supabase.com:5432/postgres`,
    );
    expect(() => sessionPoolerTarget(direct, 'evil.example.com')).toThrow();
  });

  it('citește calea opțională a certificatului CA', () => {
    expect(caCertPath({})).toBeNull();
    expect(caCertPath({ SUPABASE_DB_CA_CERT: ' diverse/prod-ca-2021.crt ' })).toBe('diverse/prod-ca-2021.crt');
  });

  it('generează doar gazde pooler Supabase', () => {
    const hosts = candidatePoolerHosts();
    expect(hosts.length).toBeGreaterThan(10);
    for (const host of hosts) expect(host).toMatch(/^aws-[01]-[a-z0-9-]+\.pooler\.supabase\.com$/);
  });

  it('găsește poolerul cu concurență limitată și trimite doar utilizatorul proiectului', async () => {
    let active = 0;
    let maxActive = 0;
    const users = new Set<string>();
    const probe = async (host: string, user: string) => {
      users.add(user);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 1));
      active -= 1;
      return host === 'aws-0-eu-west-2.pooler.supabase.com';
    };
    expect(await findSessionPooler(REF, { probe, concurrency: 3 })).toBe('aws-0-eu-west-2.pooler.supabase.com');
    expect(maxActive).toBeLessThanOrEqual(3);
    expect([...users]).toEqual([`postgres.${REF}`]);
    expect(await findSessionPooler(REF, { probe: async () => false })).toBeNull();
  });
});
