import { beforeEach, describe, expect, it } from 'vitest';
import { developerFromEnv, login, type LoginDeps } from '../src/lib/auth/login';
import type { LoginIdentifier } from '../src/lib/auth/identifier';
import type { SignInResult } from '../src/lib/auth/provider';

const KEY = 'client';
const DEV = { username: 'dev-test', password: 'parola-dev-12345', bypassGuard: false };

interface Fake {
  deps: LoginDeps;
  failures: number;
  banned: Date | null;
  resets: number;
  signIns: string[];
  ensured: string[];
  passwords: Map<string, string>;
  resolved: LoginIdentifier[];
}

function fake(developer: LoginDeps['developer'] = DEV): Fake {
  const state: Fake = {
    failures: 0,
    banned: null,
    resets: 0,
    signIns: [],
    ensured: [],
    passwords: new Map([['profil-enorias', 'parola-buna-1']]),
    resolved: [],
    deps: undefined as unknown as LoginDeps,
  };
  state.deps = {
    developer,
    guard: {
      status: async () => state.banned,
      registerFailure: async () => {
        state.failures += 1;
        if (state.failures >= 5) state.banned = new Date(Date.now() + 600_000);
        return state.banned;
      },
      reset: async () => {
        state.resets += 1;
        state.failures = 0;
        state.banned = null;
      },
    },
    directory: {
      resolve: async (identifier) => {
        state.resolved.push(identifier);
        return identifier.kind === 'name' && identifier.name === 'Enoriaș Test' ? 'profil-enorias' : null;
      },
      ensureEnvDeveloper: async () => ({ profileId: 'profil-dev', authUserId: null }),
    },
    provider: {
      getSessionAuthUserId: async () => null,
      signIn: async (profileId, password): Promise<SignInResult> => {
        state.signIns.push(profileId);
        return state.passwords.get(profileId) === password ? 'ok' : 'invalid';
      },
      ensureAccount: async (profileId, password) => {
        state.ensured.push(profileId);
        state.passwords.set(profileId, password);
      },
      changePassword: async () => 'unavailable',
      verifyPassword: async () => 'unavailable',
      deleteAccount: async () => undefined,
      signOut: async () => {},
    },
  };
  return state;
}

let f: Fake;
beforeEach(() => {
  f = fake();
});

describe('autentificare utilizator', () => {
  it('reușește cu parola corectă și resetează contorul', async () => {
    expect(await login(f.deps, KEY, 'Enoriaș Test', 'parola-buna-1')).toEqual({ status: 'ok' });
    expect(f.resets).toBe(1);
  });

  it('numără eșecurile și blochează după 5', async () => {
    for (let i = 0; i < 4; i += 1) {
      expect(await login(f.deps, KEY, 'Enoriaș Test', 'gresit')).toEqual({ status: 'invalid' });
    }
    expect((await login(f.deps, KEY, 'Necunoscut', 'gresit')).status).toBe('blocked');
    // Blocat: nici parola corectă nu mai este verificată.
    const before = f.signIns.length;
    expect((await login(f.deps, KEY, 'Enoriaș Test', 'parola-buna-1')).status).toBe('blocked');
    expect(f.signIns.length).toBe(before);
  });

  it('identificatorii și parolele invalide contează ca eșecuri', async () => {
    await login(f.deps, KEY, 'x', 'ceva');
    await login(f.deps, KEY, 'Enoriaș Test', '');
    await login(f.deps, KEY, 'Enoriaș Test', 'p'.repeat(257));
    expect(f.failures).toBe(3);
    expect(f.signIns).toEqual([]);
  });

  it('rezolvă numele obișnuite prin directorul de conturi', async () => {
    await login(f.deps, KEY, 'Enoriaș Test', 'gresit');
    expect(f.resolved).toEqual([{ kind: 'name', name: 'Enoriaș Test' }]);
  });
});

describe('autentificare developer din variabile', () => {
  it('creează contul tehnic la prima autentificare', async () => {
    expect(await login(f.deps, KEY, ' dev-test ', DEV.password)).toEqual({ status: 'ok' });
    expect(f.ensured).toEqual(['profil-dev']);
    expect(await login(f.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'ok' });
    expect(f.ensured).toEqual(['profil-dev']);
    expect(f.resolved).toEqual([]);
  });

  it('parola greșită este un eșec obișnuit', async () => {
    expect(await login(f.deps, KEY, 'dev-test', 'gresit')).toEqual({ status: 'invalid' });
    expect(f.failures).toBe(1);
    expect(f.signIns).toEqual([]);
  });

  it('când este blocat, developerul intră doar dacă ocolirea este activă', async () => {
    f.banned = new Date(Date.now() + 600_000);
    expect((await login(f.deps, KEY, 'dev-test', DEV.password)).status).toBe('blocked');

    const bypass = fake({ ...DEV, bypassGuard: true });
    bypass.banned = new Date(Date.now() + 600_000);
    expect(await login(bypass.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'ok' });
    expect(bypass.banned).toBeNull();
  });

  it('ocolirea nu ajută alți utilizatori', async () => {
    const bypass = fake({ ...DEV, bypassGuard: true });
    bypass.banned = new Date(Date.now() + 600_000);
    expect((await login(bypass.deps, KEY, 'Enoriaș Test', 'parola-buna-1')).status).toBe('blocked');
  });

  it('fără variabile, numele developerului este tratat ca orice nume', async () => {
    const none = fake(null);
    expect(await login(none.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'invalid' });
    expect(none.resolved).toHaveLength(1);
  });
});

describe('developer când baza de date nu răspunde', () => {
  const down = async (): Promise<never> => {
    throw new Error('conexiune refuzată');
  };

  it('primește sesiunea doar citire în loc de eroare', async () => {
    f.deps.guard.status = down;
    f.deps.directory.ensureEnvDeveloper = down;
    expect(await login(f.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'developer_readonly' });
  });

  it('primește sesiunea doar citire când Supabase Auth este indisponibil', async () => {
    f.deps.provider.signIn = async () => 'unavailable';
    expect(await login(f.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'developer_readonly' });
  });

  it('primește sesiunea doar citire când crearea contului tehnic eșuează', async () => {
    f.deps.provider.ensureAccount = down;
    expect(await login(f.deps, KEY, 'dev-test', DEV.password)).toEqual({ status: 'developer_readonly' });
  });

  it('parola greșită rămâne refuzată, fără eroare de serviciu', async () => {
    f.deps.guard.status = down;
    f.deps.guard.registerFailure = down;
    expect(await login(f.deps, KEY, 'dev-test', 'gresit')).toEqual({ status: 'invalid' });
  });

  it('blocarea activă se respectă chiar dacă restul bazei de date nu răspunde', async () => {
    f.banned = new Date(Date.now() + 600_000);
    f.deps.directory.ensureEnvDeveloper = down;
    expect((await login(f.deps, KEY, 'dev-test', DEV.password)).status).toBe('blocked');
  });

  it('utilizatorii obișnuiți nu primesc acces fără baza de date', async () => {
    f.deps.guard.status = down;
    await expect(login(f.deps, KEY, 'Enoriaș Test', 'parola-buna-1')).rejects.toThrow();
  });
});

describe('developerFromEnv', () => {
  it('validează variabilele', () => {
    expect(developerFromEnv(undefined, undefined, false)).toBeNull();
    expect(developerFromEnv('dev', 'scurta', false)).toBeNull();
    expect(developerFromEnv('d', 'parola-suficient-de-lunga', false)).toBeNull();
    expect(developerFromEnv(' dev ', 'parola-suficient-de-lunga', true)).toEqual({
      username: 'dev',
      password: 'parola-suficient-de-lunga',
      bypassGuard: true,
    });
  });
});
