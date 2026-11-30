import { describe, expect, it } from 'vitest';
import {
  createPersonalDataCipher,
  isSealed,
  normalizeForLookup,
  reveal,
  revealRows,
  sealedIdentityParams,
  UNAVAILABLE_LABEL,
} from '../src/lib/personal-data/cipher';
import { clientKey } from '../src/lib/auth/crypto';

// Chei fictive, doar pentru teste.
const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');

describe('criptarea datelor personale', () => {
  it('criptează cu IV aleator și decriptează doar pentru același câmp', async () => {
    const cipher = createPersonalDataCipher(KEY);
    const first = await cipher.seal('display_name', 'Maria Test');
    const second = await cipher.seal('display_name', 'Maria Test');
    expect(isSealed(first)).toBe(true);
    expect(first).not.toBe(second);
    expect(first).not.toContain('Maria');
    expect(await cipher.open('display_name', first)).toBe('Maria Test');
    await expect(cipher.open('email', first)).rejects.toThrow(/decriptate/);
  });

  it('detectează alterarea și cheia greșită', async () => {
    const sealed = await createPersonalDataCipher(KEY).seal('email', 'test@example.test');
    const tampered = `${sealed.slice(0, -2)}${sealed.endsWith('A') ? 'B' : 'A'}A`;
    await expect(createPersonalDataCipher(KEY).open('email', tampered)).rejects.toThrow();
    await expect(createPersonalDataCipher(OTHER_KEY).open('email', sealed)).rejects.toThrow();
  });

  it('lasă neschimbate valorile vechi, necriptate', async () => {
    expect(await createPersonalDataCipher(KEY).open('display_name', 'Nume Vechi')).toBe('Nume Vechi');
  });

  it('indexul de căutare este stabil, normalizat și depinde de cheie', async () => {
    const cipher = createPersonalDataCipher(KEY);
    const lookup = await cipher.lookup('display_name', 'Maria   Test');
    expect(lookup).toMatch(/^[0-9a-f]{64}$/);
    expect(await cipher.lookup('display_name', ' maria test ')).toBe(lookup);
    expect(await cipher.lookup('email', 'maria test')).not.toBe(lookup);
    expect(await createPersonalDataCipher(OTHER_KEY).lookup('display_name', 'Maria Test')).not.toBe(lookup);
    expect(normalizeForLookup('email', ' Ion@Example.TEST ')).toBe('ion@example.test');
    expect(normalizeForLookup('phone', '+40722123456')).toBe('+40722123456');
  });

  it('refuză cheile cu altă lungime', async () => {
    await expect(createPersonalDataCipher(Buffer.alloc(16).toString('base64')).seal('phone', '+40700000000')).rejects.toThrow(/32 de octeți/);
  });

  it('pregătește parametrii RPC, cu câmpuri opționale goale', async () => {
    const cipher = createPersonalDataCipher(KEY);
    const params = await sealedIdentityParams(cipher, { displayName: 'Ion Test', email: null, phone: '+40700000001' });
    expect(isSealed(params.p_display_name ?? '')).toBe(true);
    expect(params.p_display_name_lookup).toBe(await cipher.lookup('display_name', 'Ion Test'));
    expect(params.p_email).toBeNull();
    expect(params.p_email_lookup).toBeNull();
    expect(await cipher.open('phone', params.p_phone ?? '')).toBe('+40700000001');
  });

  it('la afișare nu aruncă și sortează după valoarea decriptată', async () => {
    const cipher = createPersonalDataCipher(KEY);
    const sealed = await cipher.seal('display_name', 'Zaharia');
    expect(await reveal(null, 'display_name', sealed)).toBe(UNAVAILABLE_LABEL);
    expect(await reveal(createPersonalDataCipher(OTHER_KEY), 'display_name', sealed)).toBe(UNAVAILABLE_LABEL);
    expect(await reveal(cipher, 'display_name', null)).toBeNull();
    const rows = await revealRows(cipher, [{ name: sealed }, { name: await cipher.seal('display_name', 'Ana') }], 'name', 'display_name', { sort: true });
    expect(rows.map((row) => row.name)).toEqual(['Ana', 'Zaharia']);
  });
});

describe('cheia de blocare la autentificare', () => {
  it('cu secret, folosește HMAC; același /64 dă aceeași cheie', async () => {
    const cipher = createPersonalDataCipher(KEY);
    const keyed = await clientKey('2001:db8:1:2::1', cipher.guardKey);
    expect(keyed).toMatch(/^[0-9a-f]{64}$/);
    expect(keyed).not.toBe(await clientKey('2001:db8:1:2::1'));
    expect(await clientKey('2001:db8:1:2:ffff::9', cipher.guardKey)).toBe(keyed);
    expect(await clientKey('2001:db8:1:2::1', createPersonalDataCipher(OTHER_KEY).guardKey)).not.toBe(keyed);
  });
});
