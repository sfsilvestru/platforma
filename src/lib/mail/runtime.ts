import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudflareSendRuntime } from '../email/cloudflare';
import { decryptIntegrationConfig, integrationIsComplete, type IntegrationKey, type IntegrationValues } from '../integrations/config';
import { createMailCipher, type MailCipher } from './cipher';
import { createS3Store, r2Endpoint } from './s3';
import { createEncryptedStore, createLayeredStore, createR2Store, isR2Bucket, objectKeyFor, type MailObjectStore } from './storage';

/**
 * Legătura cu bindingurile Workerului (`MAIL_STORAGE`, `MAIL_SEND`), cu secretul `MAIL_ENCRYPTION_KEY` și cu
 * adaptoarele de stocare configurate în consola developer. Este singurul modul care importă `cloudflare:*`.
 */
export interface MailWorkerEnv {
  MAIL_STORAGE?: unknown;
  MAIL_SEND?: unknown;
  MAIL_ENCRYPTION_KEY?: string;
}

export type MailStorageKey = Extract<IntegrationKey, `mail_storage.${string}`>;

/**
 * Adaptoarele de stocare a originalelor .eml. Pentru alt furnizor: adaptor nou al interfeței `MailObjectStore`,
 * integrare nouă `mail_storage.*` în `INTEGRATIONS` și în `integration_configs` (migrare) și o intrare aici.
 */
export const MAIL_STORAGE_ADAPTERS: Record<MailStorageKey, (values: IntegrationValues, env: MailWorkerEnv) => MailObjectStore | null> = {
  'mail_storage.r2_binding': (_values, env) => (isR2Bucket(env.MAIL_STORAGE) ? createR2Store(env.MAIL_STORAGE) : null),
  'mail_storage.r2': (values) => createS3Store({
    endpoint: r2Endpoint(values.accountId),
    region: 'auto',
    bucket: values.bucket,
    accessKeyId: values.accessKeyId,
    secretAccessKey: values.secretAccessKey,
  }),
  'mail_storage.s3': (values) => createS3Store({
    endpoint: values.endpoint,
    region: values.region,
    bucket: values.bucket,
    accessKeyId: values.accessKeyId,
    secretAccessKey: values.secretAccessKey,
  }),
};

export function isMailStorageKey(key: string): key is MailStorageKey {
  return Object.hasOwn(MAIL_STORAGE_ADAPTERS, key);
}

let cachedCipher: { key: string; cipher: MailCipher } | undefined;

function mailCipher(key: string): MailCipher {
  if (cachedCipher?.key !== key) cachedCipher = { key, cipher: createMailCipher(key) };
  return cachedCipher.cipher;
}

/** Adaptorul brut (fără criptare) sau `null` dacă setările sunt incomplete ori bindingul lipsește. */
export function rawMailStore(key: MailStorageKey, values: IntegrationValues, env: MailWorkerEnv): MailObjectStore | null {
  return integrationIsComplete(key, values) ? MAIL_STORAGE_ADAPTERS[key](values, env) : null;
}

interface StorageAdapterRow {
  key: string;
  encrypted_config: string | null;
  is_primary: boolean;
}

/**
 * Stocarea criptată din adaptoarele active (principalul primul; citește cu cheia secretă, ca furnizorul de e-mail)
 * sau `null` dacă `MAIL_ENCRYPTION_KEY` lipsește ori niciun adaptor nu este disponibil.
 */
export async function mailStoreFromEnv(env: MailWorkerEnv, admin: SupabaseClient, appKey: string | undefined): Promise<MailObjectStore | null> {
  if (!env.MAIL_ENCRYPTION_KEY) return null;
  const { data, error } = await admin.rpc('mail_storage_adapters');
  if (error) throw new Error(`Adaptoarele de stocare nu sunt disponibile (${error.code ?? 'necunoscut'}).`);
  const stores: MailObjectStore[] = [];
  for (const row of (data ?? []) as StorageAdapterRow[]) {
    if (!isMailStorageKey(row.key)) continue;
    let values: IntegrationValues = {};
    if (row.encrypted_config) {
      if (!appKey) continue;
      try {
        values = await decryptIntegrationConfig(appKey, row.encrypted_config);
      } catch {
        console.error('Configurarea stocării nu poate fi decriptată', { key: row.key });
        continue;
      }
    }
    const store = rawMailStore(row.key, values, env);
    if (store) stores.push(store);
    else console.error('Adaptorul de stocare activ nu este disponibil', { key: row.key });
  }
  return stores.length ? createEncryptedStore(createLayeredStore(stores), mailCipher(env.MAIL_ENCRYPTION_KEY)) : null;
}

async function workerEnv(): Promise<MailWorkerEnv> {
  const { env } = await import('cloudflare:workers');
  return env as MailWorkerEnv;
}

/** Stocarea criptată sau `null` dacă cheia sau adaptoarele lipsesc. */
export async function loadMailStore(admin: () => SupabaseClient, appKey: string | undefined): Promise<MailObjectStore | null> {
  try {
    return await mailStoreFromEnv(await workerEnv(), admin(), appKey);
  } catch (error) {
    console.error('Stocarea corespondenței nu a putut fi încărcată', { message: error instanceof Error ? error.message : 'necunoscut' });
    return null;
  }
}

/** Test din consola developer: scrie, citește și șterge un obiect de probă (fără conținut real). */
export async function checkMailStore(key: MailStorageKey, values: IntegrationValues, env?: MailWorkerEnv): Promise<void> {
  const store = rawMailStore(key, values, env ?? (await workerEnv()));
  if (!store) throw new Error(key === 'mail_storage.r2_binding' ? 'Bindingul MAIL_STORAGE lipsește din Worker.' : 'Setările sunt incomplete.');
  const objectKey = objectKeyFor(crypto.randomUUID());
  const probe = new TextEncoder().encode('test platforma');
  await store.put(objectKey, probe);
  try {
    const read = await store.get(objectKey);
    if (!read || new TextDecoder().decode(read) !== 'test platforma') throw new Error('Obiectul de test nu a putut fi citit înapoi.');
  } finally {
    await store.delete([objectKey]);
  }
}

export function cloudflareSendFromEnv(env: MailWorkerEnv): CloudflareSendRuntime | null {
  const binding = env.MAIL_SEND as { send?: (message: unknown) => Promise<unknown> } | undefined;
  if (typeof binding?.send !== 'function') return null;
  return {
    async send(from, to, raw) {
      const { EmailMessage } = await import('cloudflare:email');
      await binding.send!(new EmailMessage(from, to, raw));
    },
  };
}

export async function loadCloudflareSend(): Promise<CloudflareSendRuntime | null> {
  try {
    return cloudflareSendFromEnv(await workerEnv());
  } catch {
    return null;
  }
}
