/**
 * Criptarea fișierelor .eml înainte de a ajunge în stocarea de obiecte (R2 sau alt adaptor). Cheia este derivată
 * (HKDF-SHA-256) din secretul Workerului `MAIL_ENCRYPTION_KEY`, separat de cheia datelor personale; stocarea nu o
 * primește niciodată. Format: `MEC1` + IV (12 octeți) + text cifrat AES-256-GCM; cheia obiectului este dată asociată,
 * deci un obiect copiat sub altă cheie nu se poate decripta.
 */
export interface MailCipher {
  encrypt(objectKey: string, data: Uint8Array): Promise<Uint8Array>;
  decrypt(objectKey: string, data: Uint8Array): Promise<Uint8Array>;
}

const MAGIC = new TextEncoder().encode('MEC1');
const HKDF_SALT = new TextEncoder().encode('platforma-sfantul-silvestru/corespondenta');
const encoder = new TextEncoder();

function decodeKey(encodedKey: string): Uint8Array<ArrayBuffer> {
  const normalized = encodedKey.trim().replace(/-/g, '+').replace(/_/g, '/');
  let raw: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
    raw = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error('MAIL_ENCRYPTION_KEY nu este configurată corect.');
  }
  if (raw.byteLength !== 32) throw new Error('MAIL_ENCRYPTION_KEY trebuie să conțină 32 de octeți în Base64.');
  return raw;
}

function copy(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(data.byteLength);
  result.set(data);
  return result;
}

export function createMailCipher(encodedKey: string): MailCipher {
  let key: Promise<CryptoKey> | undefined;
  const getKey = () =>
    (key ??= (async () => {
      const master = await crypto.subtle.importKey('raw', decodeKey(encodedKey), 'HKDF', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: encoder.encode('eml-v1') },
        master,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
    })());

  return {
    async encrypt(objectKey, data) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(objectKey) },
        await getKey(),
        copy(data),
      );
      const result = new Uint8Array(MAGIC.byteLength + iv.byteLength + ciphertext.byteLength);
      result.set(MAGIC, 0);
      result.set(iv, MAGIC.byteLength);
      result.set(new Uint8Array(ciphertext), MAGIC.byteLength + iv.byteLength);
      return result;
    },

    async decrypt(objectKey, data) {
      if (data.byteLength < MAGIC.byteLength + 12 + 16 || MAGIC.some((byte, index) => data[index] !== byte)) {
        throw new Error('Formatul mesajului criptat nu este recunoscut.');
      }
      const iv = copy(data.subarray(MAGIC.byteLength, MAGIC.byteLength + 12));
      try {
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(objectKey) },
          await getKey(),
          copy(data.subarray(MAGIC.byteLength + 12)),
        );
        return new Uint8Array(plaintext);
      } catch {
        throw new Error('Mesajul nu poate fi decriptat. Verificați MAIL_ENCRYPTION_KEY.');
      }
    },
  };
}
