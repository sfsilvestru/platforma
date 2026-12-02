import type { MailCipher } from './cipher';

/**
 * Stocarea originalelor .eml, independentă de furnizor. Restul aplicației folosește doar `MailObjectStore`;
 * adaptoarele concrete (R2 prin bindingul Workerului `MAIL_STORAGE`, R2 cu cheie de acces sau altă stocare S3, vezi
 * `s3.ts`) se aleg în consola developer → Corespondență (`MAIL_STORAGE_ADAPTERS` din `runtime.ts`). Conținutul ajunge
 * la adaptor deja criptat (`createEncryptedStore`).
 */
export interface MailObjectStore {
  put(key: string, data: Uint8Array): Promise<void>;
  /** `null` dacă obiectul nu există. */
  get(key: string): Promise<Uint8Array | null>;
  delete(keys: readonly string[]): Promise<void>;
}

export class MailStorageUnavailableError extends Error {
  constructor(reason: string) {
    super(`Stocarea corespondenței nu este disponibilă: ${reason}.`);
    this.name = 'MailStorageUnavailableError';
  }
}

const OBJECT_KEY_RE = /^mail\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function objectKeyFor(messageId: string): string {
  const key = `mail/${messageId.toLowerCase()}`;
  if (!OBJECT_KEY_RE.test(key)) throw new Error('ID de mesaj invalid.');
  return key;
}

export function isObjectKey(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_KEY_RE.test(value);
}

/** Subsetul API-ului R2 folosit de adaptor. */
export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string | string[]): Promise<void>;
}

export function isR2Bucket(value: unknown): value is R2BucketLike {
  const bucket = value as Partial<R2BucketLike> | null;
  return typeof bucket?.put === 'function' && typeof bucket.get === 'function' && typeof bucket.delete === 'function';
}

export function createR2Store(bucket: R2BucketLike): MailObjectStore {
  return {
    async put(key, data) {
      await bucket.put(key, data, { httpMetadata: { contentType: 'application/octet-stream' } });
    },
    async get(key) {
      const object = await bucket.get(key);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    },
    async delete(keys) {
      // R2 acceptă cel mult 1000 de chei pe apel.
      for (let offset = 0; offset < keys.length; offset += 1000) await bucket.delete(keys.slice(offset, offset + 1000));
    },
  };
}

/** Pentru teste și dezvoltare. */
export function createMemoryStore(): MailObjectStore & { readonly objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key, data) {
      objects.set(key, data.slice());
    },
    async get(key) {
      return objects.get(key)?.slice() ?? null;
    },
    async delete(keys) {
      for (const key of keys) objects.delete(key);
    },
  };
}

/**
 * Mai multe adaptoare active: mesajele noi ajung în cel principal; citirea încearcă în ordine și celelalte (mesaje
 * vechi, după schimbarea stocării), iar ștergerea se face peste tot.
 */
export function createLayeredStore(stores: readonly MailObjectStore[]): MailObjectStore {
  const [primary] = stores;
  if (!primary) throw new Error('Niciun adaptor de stocare.');
  if (stores.length === 1) return primary;
  return {
    put: (key, data) => primary.put(key, data),
    async get(key) {
      for (const store of stores) {
        const data = await store.get(key);
        if (data) return data;
      }
      return null;
    },
    async delete(keys) {
      for (const store of stores) await store.delete(keys);
    },
  };
}

export function createEncryptedStore(inner: MailObjectStore, cipher: MailCipher): MailObjectStore {
  return {
    async put(key, data) {
      await inner.put(key, await cipher.encrypt(key, data));
    },
    async get(key) {
      const data = await inner.get(key);
      return data ? cipher.decrypt(key, data) : null;
    },
    delete: (keys) => inner.delete(keys),
  };
}
