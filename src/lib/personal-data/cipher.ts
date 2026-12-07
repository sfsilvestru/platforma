/**
 * Protecția datelor personale la nivel de aplicație. Numele vizual, numele de familie și prenumele, e-mailul, telefonul, numele grupurilor, adresele
 * de livrare și metadatele corespondenței (subiecte, etichete) se stochează în baza de date doar criptate (AES-256-GCM, IV aleator, câmpul ca date asociate). Căutarea exactă
 * (autentificare, unicitate) folosește un index HMAC-SHA-256 al valorii normalizate. Toate cheile sunt derivate
 * (HKDF-SHA-256) din secretul Workerului `PERSONAL_DATA_ENCRYPTION_KEY`; baza de date nu le primește niciodată.
 */
export type PersonalField =
  | 'display_name'
  | 'last_name'
  | 'first_name'
  | 'email'
  | 'phone'
  | 'group_name'
  | 'address'
  | 'mail_subject'
  | 'mail_label'
  | 'mail_meta'
  | 'push_subscription'
  | 'confession_request'
  | 'catechesis_coordinator';
export type LookupField = 'display_name' | 'email' | 'phone' | 'push_endpoint' | 'group_name';

export interface PersonalDataCipher {
  seal(field: PersonalField, plaintext: string): Promise<string>;
  /** Decriptează; valorile vechi, necriptate, sunt întoarse neschimbate. Aruncă dacă textul cifrat este alterat. */
  open(field: PersonalField, stored: string): Promise<string>;
  lookup(field: LookupField, plaintext: string): Promise<string>;
  /** HMAC pentru cheia de blocare la autentificare (adresa IP nu se stochează și nu poate fi recalculată fără secret). */
  guardKey(data: string): Promise<string>;
}

export const SEALED_PREFIX = 'pd1.';
export const UNAVAILABLE_LABEL = '[date indisponibile]';
const SEALED_RE = /^pd1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const HKDF_SALT = new TextEncoder().encode('platforma-sfantul-silvestru/date-personale');
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function isSealed(value: string): boolean {
  return SEALED_RE.test(value);
}

/** Forma normalizată folosită pentru indexul de căutare; aceeași la creare și la autentificare. */
export function normalizeForLookup(field: LookupField, value: string): string {
  const trimmed = value.normalize('NFC').trim();
  if (field === 'display_name') return trimmed.replace(/\s+/g, ' ').toLowerCase();
  if (field === 'email') return trimmed.toLowerCase();
  // Numele de grup sunt unice indiferent de majuscule, diacritice, spații, puncte, cratime sau underscore.
  if (field === 'group_name') return trimmed.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s._-]+/g, '');
  return trimmed;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface DerivedKeys {
  encryption: CryptoKey;
  lookup: CryptoKey;
  guard: CryptoKey;
}

async function deriveKeys(encodedKey: string): Promise<DerivedKeys> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromBase64Url(encodedKey.trim());
  } catch {
    throw new Error('PERSONAL_DATA_ENCRYPTION_KEY nu este configurată corect.');
  }
  if (raw.byteLength !== 32) throw new Error('PERSONAL_DATA_ENCRYPTION_KEY trebuie să conțină 32 de octeți în Base64.');
  const master = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: encoder.encode(info) },
      master,
      algorithm,
      false,
      usages,
    );
  const [encryption, lookup, guard] = await Promise.all([
    derive('criptare-v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    derive('cautare-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
    derive('blocare-autentificare-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
  ]);
  return { encryption, lookup, guard };
}

export function createPersonalDataCipher(encodedKey: string): PersonalDataCipher {
  let keys: Promise<DerivedKeys> | undefined;
  const getKeys = () => (keys ??= deriveKeys(encodedKey));

  return {
    async seal(field, plaintext) {
      const { encryption } = await getKeys();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(field) },
        encryption,
        encoder.encode(plaintext),
      );
      return `${SEALED_PREFIX}${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
    },

    async open(field, stored) {
      if (!isSealed(stored)) return stored;
      const { encryption } = await getKeys();
      const [, iv, ciphertext] = stored.split('.');
      try {
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: encoder.encode(field) },
          encryption,
          fromBase64Url(ciphertext),
        );
        return decoder.decode(plaintext);
      } catch {
        throw new Error('Datele personale nu pot fi decriptate. Verificați PERSONAL_DATA_ENCRYPTION_KEY.');
      }
    },

    async lookup(field, plaintext) {
      const { lookup } = await getKeys();
      const data = encoder.encode(`${field}:${normalizeForLookup(field, plaintext)}`);
      return toHex(await crypto.subtle.sign('HMAC', lookup, data));
    },

    async guardKey(data) {
      const { guard } = await getKeys();
      return toHex(await crypto.subtle.sign('HMAC', guard, encoder.encode(data)));
    },
  };
}

/** Pereche valoare criptată + index de căutare, sau null pentru câmpuri opționale goale. */
export async function sealWithLookup(
  cipher: PersonalDataCipher,
  field: Extract<LookupField, PersonalField>,
  plaintext: string | null,
): Promise<{ value: string; lookup: string } | { value: null; lookup: null }> {
  if (plaintext === null) return { value: null, lookup: null };
  const [value, lookup] = await Promise.all([cipher.seal(field, plaintext), cipher.lookup(field, plaintext)]);
  return { value, lookup };
}

/** Parametrii RPC pentru numele unui grup nou (criptat + indexul de unicitate). */
export async function sealedGroupNameParams(cipher: PersonalDataCipher, name: string) {
  const sealed = await sealWithLookup(cipher, 'group_name', name);
  return { p_name: sealed.value, p_name_lookup: sealed.lookup };
}

/** Codul SQL pentru un nume de familie sau grup social deja folosit în platformă. */
export const GROUP_NAME_TAKEN_CODE = 'GN001';
export const GROUP_NAME_TAKEN_MESSAGE =
  'Există deja în platformă o familie sau un grup social cu acest nume (nu contează majusculele, diacriticele, spațiile, punctele, cratimele sau underscore-urile). Alegeți alt nume.';
export async function sealedIdentityParams(
  cipher: PersonalDataCipher,
  input: { displayName: string | null; email?: string | null; phone?: string | null },
) {
  const [name, email, phone] = await Promise.all([
    sealWithLookup(cipher, 'display_name', input.displayName),
    sealWithLookup(cipher, 'email', input.email ?? null),
    sealWithLookup(cipher, 'phone', input.phone ?? null),
  ]);
  return {
    p_display_name: name.value,
    p_display_name_lookup: name.lookup,
    p_email: email.value,
    p_email_lookup: email.lookup,
    p_phone: phone.value,
    p_phone_lookup: phone.lookup,
  };
}

/** Parametrii RPC pentru numele de familie și prenume (criptate, fără index de căutare). */
export async function sealedNameParams(
  cipher: PersonalDataCipher,
  input: { lastName: string | null; firstName: string | null },
) {
  const [lastName, firstName] = await Promise.all([
    input.lastName === null ? null : cipher.seal('last_name', input.lastName),
    input.firstName === null ? null : cipher.seal('first_name', input.firstName),
  ]);
  return { p_last_name: lastName, p_first_name: firstName };
}

/**
 * Pentru afișare: nu aruncă niciodată. Valorile criptate fără cheie sau cu cheie greșită devin `UNAVAILABLE_LABEL`,
 * ca o configurare greșită să nu blocheze paginile.
 */
export async function reveal(
  cipher: PersonalDataCipher | null,
  field: PersonalField,
  stored: string | null | undefined,
): Promise<string | null> {
  if (stored === null || stored === undefined) return null;
  if (!isSealed(stored)) return stored;
  if (!cipher) return UNAVAILABLE_LABEL;
  try {
    return await cipher.open(field, stored);
  } catch {
    console.error('Date personale imposibil de decriptat', { field });
    return UNAVAILABLE_LABEL;
  }
}

/** Decriptează un câmp într-o listă de rânduri și le sortează după valoarea decriptată, dacă se cere. */
export async function revealRows<T extends object, K extends keyof T & string>(
  cipher: PersonalDataCipher | null,
  rows: readonly T[],
  key: K,
  field: PersonalField,
  options: { sort?: boolean } = {},
): Promise<T[]> {
  const revealed = await Promise.all(
    rows.map(async (row) => ({ ...row, [key]: await reveal(cipher, field, row[key] as string | null) }) as T),
  );
  if (options.sort) {
    revealed.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'ro-RO'));
  }
  return revealed;
}

export class PersonalDataUnavailableError extends Error {
  constructor() {
    super('Criptarea datelor personale nu este configurată (PERSONAL_DATA_ENCRYPTION_KEY).');
    this.name = 'PersonalDataUnavailableError';
  }
}

export function requireCipher(cipher: PersonalDataCipher | null): PersonalDataCipher {
  if (!cipher) throw new PersonalDataUnavailableError();
  return cipher;
}
