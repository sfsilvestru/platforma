import { describe, expect, it } from 'vitest';
import { createAppLock, isLockExemptPath, safeReturnPath, UNLOCK_TTL_SECONDS } from '../src/lib/auth/app-lock';

const SECRET = 'cheie-de-test-pentru-blocare-0123456789';
const PROFILE = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';

describe('blocarea aplicației', () => {
  it('necesită o cheie suficient de lungă', () => {
    expect(createAppLock('scurtă')).toBeNull();
    expect(createAppLock(SECRET)).not.toBeNull();
  });

  it('modul de blocare este legat de profil și de semnătură', async () => {
    const lock = createAppLock(SECRET)!;
    const value = await lock.lockValue(PROFILE, 'cheie');
    expect(await lock.readLock(value, PROFILE)).toBe('cheie');
    expect(await lock.readLock(value, OTHER)).toBeNull();
    expect(await lock.readLock(value.replace('cheie', 'login'), PROFILE)).toBeNull();
    expect(await createAppLock(`${SECRET}-alta`)!.readLock(value, PROFILE)).toBeNull();
    expect(await lock.readLock(undefined, PROFILE)).toBeNull();
  });

  it('deblocarea expiră după inactivitate', async () => {
    const lock = createAppLock(SECRET)!;
    const now = Date.UTC(2026, 11, 3, 12);
    const value = await lock.unlockValue(now);
    expect(await lock.isUnlocked(value, now + (UNLOCK_TTL_SECONDS - 1) * 1000)).toBe(true);
    expect(await lock.isUnlocked(value, now + UNLOCK_TTL_SECONDS * 1000)).toBe(false);
    expect(await lock.isUnlocked('v1.9999999999.semnatura', now)).toBe(false);
  });

  it('provocarea WebAuthn este legată de scop, profil și durată', async () => {
    const lock = createAppLock(SECRET)!;
    const now = Date.UTC(2026, 11, 3, 12);
    const value = await lock.challengeValue('provocare_abc-123', 'deblocare', PROFILE, now);
    expect(await lock.readChallenge(value, 'deblocare', PROFILE, now)).toBe('provocare_abc-123');
    expect(await lock.readChallenge(value, 'inregistrare', PROFILE, now)).toBeNull();
    expect(await lock.readChallenge(value, 'deblocare', OTHER, now)).toBeNull();
    expect(await lock.readChallenge(value, 'deblocare', PROFILE, now + 10 * 60_000)).toBeNull();
  });

  it('se întoarce doar la căi locale', () => {
    expect(safeReturnPath('/spovedanie/live?preot=x')).toBe('/spovedanie/live?preot=x');
    expect(safeReturnPath('//exemplu.test')).toBe('/bun-venit');
    expect(safeReturnPath('https://exemplu.test')).toBe('/bun-venit');
    expect(safeReturnPath('/\\exemplu.test')).toBe('/bun-venit');
    expect(safeReturnPath('/deblocare?inapoi=/x')).toBe('/bun-venit');
    expect(safeReturnPath('/api/notificari')).toBe('/bun-venit');
    expect(safeReturnPath(null)).toBe('/bun-venit');
  });

  it('lasă accesibile doar paginile de deblocare și ieșirea din cont', () => {
    expect(isLockExemptPath('/deblocare')).toBe(true);
    expect(isLockExemptPath('/deblocare/configurare')).toBe(true);
    expect(isLockExemptPath('/api/deblocare/verificare')).toBe(true);
    expect(isLockExemptPath('/api/auth/logout')).toBe(true);
    expect(isLockExemptPath('/deblocarex')).toBe(false);
    expect(isLockExemptPath('/spovedanie')).toBe(false);
  });
});
