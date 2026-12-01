import type { CloudflareSendRuntime } from '../email/cloudflare';
import { createMailCipher, type MailCipher } from './cipher';
import { createEncryptedStore, createR2Store, isR2Bucket, type MailObjectStore } from './storage';

/**
 * Legătura cu bindingurile Workerului (`MAIL_STORAGE`, `MAIL_SEND`) și cu secretul `MAIL_ENCRYPTION_KEY`.
 * Este singurul modul care importă `cloudflare:*`; schimbarea furnizorului de stocare se face în `mailStoreFromEnv`.
 */
export interface MailWorkerEnv {
  MAIL_STORAGE?: unknown;
  MAIL_SEND?: unknown;
  MAIL_ENCRYPTION_KEY?: string;
}

let cachedCipher: { key: string; cipher: MailCipher } | undefined;

function mailCipher(key: string): MailCipher {
  if (cachedCipher?.key !== key) cachedCipher = { key, cipher: createMailCipher(key) };
  return cachedCipher.cipher;
}

export function mailStoreFromEnv(env: MailWorkerEnv): MailObjectStore | null {
  if (!env.MAIL_ENCRYPTION_KEY || !isR2Bucket(env.MAIL_STORAGE)) return null;
  return createEncryptedStore(createR2Store(env.MAIL_STORAGE), mailCipher(env.MAIL_ENCRYPTION_KEY));
}

async function workerEnv(): Promise<MailWorkerEnv> {
  const { env } = await import('cloudflare:workers');
  return env as MailWorkerEnv;
}

/** Stocarea criptată sau `null` dacă bindingul sau cheia lipsesc. */
export async function loadMailStore(): Promise<MailObjectStore | null> {
  try {
    return mailStoreFromEnv(await workerEnv());
  } catch (error) {
    console.error('Stocarea corespondenței nu a putut fi încărcată', { message: error instanceof Error ? error.message : 'necunoscut' });
    return null;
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
