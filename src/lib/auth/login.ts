import { parseLoginIdentifier, type LoginIdentifier } from './identifier';
import { safeEqual } from './crypto';
import type { AuthProvider } from './provider';

// Valori standard de tip fail2ban: 5 eșecuri în 10 minute => blocare 10 minute.
export const LOGIN_GUARD = { maxFailures: 5, windowSeconds: 600, banSeconds: 600 } as const;
export const MAX_PASSWORD_LENGTH = 256;

export interface LoginGuard {
  status(key: string): Promise<Date | null>;
  registerFailure(key: string): Promise<Date | null>;
  reset(key: string): Promise<void>;
}

export interface AccountDirectory {
  resolve(identifier: LoginIdentifier): Promise<string | null>;
  ensureEnvDeveloper(displayName: string): Promise<{ profileId: string; authUserId: string | null }>;
}

export interface DeveloperCredentials {
  username: string;
  password: string;
  /** Dacă este true, developerul se poate autentifica și când conexiunea lui este blocată. */
  bypassGuard: boolean;
}

export interface LoginDeps {
  guard: LoginGuard;
  directory: AccountDirectory;
  provider: AuthProvider;
  developer: DeveloperCredentials | null;
}

export type LoginOutcome =
  | { status: 'ok' }
  | { status: 'invalid' }
  | { status: 'blocked'; until: Date }
  | { status: 'unavailable' };

export async function login(deps: LoginDeps, clientKey: string, rawIdentifier: string, password: string): Promise<LoginOutcome> {
  const { guard, directory, provider, developer } = deps;
  const isDeveloper = developer !== null && (await safeEqual(rawIdentifier.trim(), developer.username));

  const bannedUntil = await guard.status(clientKey);
  if (bannedUntil && !(isDeveloper && developer.bypassGuard)) return { status: 'blocked', until: bannedUntil };

  const failed = async (): Promise<LoginOutcome> => {
    const until = await guard.registerFailure(clientKey);
    return until ? { status: 'blocked', until } : { status: 'invalid' };
  };
  const succeeded = async (): Promise<LoginOutcome> => {
    await guard.reset(clientKey);
    return { status: 'ok' };
  };

  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return failed();

  if (isDeveloper) {
    if (!(await safeEqual(password, developer.password))) return failed();
    const account = await directory.ensureEnvDeveloper(developer.username);
    let result = await provider.signIn(account.profileId, password);
    if (result === 'invalid') {
      // Prima autentificare sau parolă schimbată în variabilele Workerului.
      await provider.ensureAccount(account.profileId, password, account.authUserId);
      result = await provider.signIn(account.profileId, password);
    }
    return result === 'ok' ? succeeded() : { status: 'unavailable' };
  }

  const identifier = parseLoginIdentifier(rawIdentifier);
  if (!identifier) return failed();
  const profileId = await directory.resolve(identifier);
  if (!profileId) return failed();

  const result = await provider.signIn(profileId, password);
  if (result === 'invalid') return failed();
  if (result === 'unavailable') return { status: 'unavailable' };
  return succeeded();
}

/** Citește configurația developerului din variabilele Workerului; null dacă lipsește sau este invalidă. */
export function developerFromEnv(
  username: string | undefined,
  password: string | undefined,
  bypassGuard: boolean,
): DeveloperCredentials | null {
  const name = username?.trim() ?? '';
  if (!name && !password) return null;
  if (name.length < 2 || name.length > 80 || !password || password.length < 12 || password.length > MAX_PASSWORD_LENGTH) {
    console.error('DEVELOPER_USERNAME/DEVELOPER_PASSWORD invalide: autentificarea developerului este dezactivată.');
    return null;
  }
  return { username: name, password, bypassGuard };
}
