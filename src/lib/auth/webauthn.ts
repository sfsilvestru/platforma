import type { AstroCookies } from 'astro';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { fromBase64Url, toBase64Url } from '../push/webpush';
import {
  CHALLENGE_COOKIE,
  CHALLENGE_TTL_SECONDS,
  LOCK_COOKIE,
  LOCK_COOKIE_MAX_AGE,
  LOCK_COOKIE_OPTIONS,
  UNLOCK_COOKIE,
  UNLOCK_TTL_SECONDS,
  type AppLock,
  type ChallengePurpose,
  type LockMode,
} from './app-lock';

// ES256 și RS256: acceptate de toate telefoanele și verificabile cu WebCrypto în Worker.
const ALGORITHMS = [-7, -257];
const RP_NAME = 'Parohia Sfântul Silvestru';

interface StoredCredential {
  credential_id: string;
  public_key: string;
  counter: number;
  transports: string[];
}

interface Context {
  locals: App.Locals;
  cookies: AstroCookies;
  url: URL;
}

async function credentials(locals: App.Locals): Promise<StoredCredential[]> {
  const { data, error } = await locals.supabase.rpc('my_app_lock_credentials');
  if (error) throw new Error('Cheile de deblocare nu au putut fi citite.');
  return (data ?? []) as StoredCredential[];
}

async function rememberChallenge(lock: AppLock, { cookies, locals }: Context, challenge: string, purpose: ChallengePurpose) {
  cookies.set(CHALLENGE_COOKIE, await lock.challengeValue(challenge, purpose, locals.profile!.id), {
    ...LOCK_COOKIE_OPTIONS,
    sameSite: 'strict',
    maxAge: CHALLENGE_TTL_SECONDS,
  });
}

async function takeChallenge(lock: AppLock, { cookies, locals }: Context, purpose: ChallengePurpose): Promise<string | null> {
  const value = cookies.get(CHALLENGE_COOKIE)?.value;
  cookies.delete(CHALLENGE_COOKIE, { path: '/' });
  return lock.readChallenge(value, purpose, locals.profile!.id);
}

export async function setLockMode(lock: AppLock, { cookies, locals }: Context, mode: LockMode) {
  cookies.set(LOCK_COOKIE, await lock.lockValue(locals.profile!.id, mode), { ...LOCK_COOKIE_OPTIONS, maxAge: LOCK_COOKIE_MAX_AGE });
  cookies.set(UNLOCK_COOKIE, await lock.unlockValue(), { ...LOCK_COOKIE_OPTIONS, maxAge: UNLOCK_TTL_SECONDS });
}

/** Modul de blocare poate fi ales sau schimbat doar pe un dispozitiv deja deblocat (sau fără blocare aleasă). */
export async function canChangeLock(lock: AppLock, { cookies, locals }: Context): Promise<boolean> {
  const mode = await lock.readLock(cookies.get(LOCK_COOKIE)?.value, locals.profile!.id);
  return mode === null || (await lock.isUnlocked(cookies.get(UNLOCK_COOKIE)?.value));
}

export async function registrationOptions(lock: AppLock, context: Context) {
  const { locals, url } = context;
  const existing = await credentials(locals);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: url.hostname,
    // Fără date personale: în managerul de chei al telefonului apare doar ID-ul contului.
    userName: `Sf. Silvestru · ID ${locals.profile!.account_id}`,
    userDisplayName: 'Sf. Silvestru',
    userID: new TextEncoder().encode(locals.profile!.id),
    attestationType: 'none',
    excludeCredentials: existing.map((item) => ({ id: item.credential_id, transports: item.transports })),
    // „preferred”: unele telefoane (manageri de parole Google/Samsung pe Android 14+) refuză cheile nedescoperibile.
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    supportedAlgorithmIDs: ALGORITHMS,
  });
  await rememberChallenge(lock, context, options.challenge, 'inregistrare');
  return options;
}

export async function authenticationOptions(lock: AppLock, context: Context) {
  const existing = await credentials(context.locals);
  if (existing.length === 0) return null;
  const options = await generateAuthenticationOptions({
    rpID: context.url.hostname,
    allowCredentials: existing.map((item) => ({ id: item.credential_id, transports: item.transports })),
    userVerification: 'required',
  });
  await rememberChallenge(lock, context, options.challenge, 'deblocare');
  return options;
}

export async function verifyRegistration(lock: AppLock, context: Context, response: RegistrationResponseJSON): Promise<boolean> {
  const challenge = await takeChallenge(lock, context, 'inregistrare');
  if (!challenge) return false;
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: context.url.origin,
    expectedRPID: context.url.hostname,
    requireUserVerification: true,
    supportedAlgorithmIDs: ALGORITHMS,
  }).catch(() => null);
  if (!result?.verified) return false;
  const { credential } = result.registrationInfo;
  const { error } = await context.locals.supabase.rpc('register_app_lock_credential', {
    p_credential_id: credential.id,
    p_public_key: toBase64Url(credential.publicKey),
    p_counter: credential.counter,
    p_transports: (credential.transports ?? []).filter((item) => /^[a-z-]{1,20}$/.test(item)).slice(0, 8),
  });
  if (error) throw new Error('Cheia de deblocare nu a putut fi salvată.');
  return true;
}

export async function verifyAuthentication(lock: AppLock, context: Context, response: AuthenticationResponseJSON): Promise<boolean> {
  const challenge = await takeChallenge(lock, context, 'deblocare');
  if (!challenge || typeof response?.id !== 'string') return false;
  const stored = (await credentials(context.locals)).find((item) => item.credential_id === response.id);
  if (!stored) return false;
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: context.url.origin,
    expectedRPID: context.url.hostname,
    credential: {
      id: stored.credential_id,
      publicKey: fromBase64Url(stored.public_key),
      counter: Number(stored.counter),
      transports: stored.transports,
    },
    requireUserVerification: true,
  }).catch(() => null);
  if (!result?.verified) return false;
  const { data } = await context.locals.supabase.rpc('touch_app_lock_credential', {
    p_credential_id: stored.credential_id,
    p_counter: result.authenticationInfo.newCounter,
  });
  return data === true;
}
