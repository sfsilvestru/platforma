import { handle } from '@astrojs/cloudflare/handler';
import { createClient } from '@supabase/supabase-js';
import { createEmailService, loadEmailProvider } from './lib/email/service';
import { handleCloudflareEmail, runMailMaintenance, type CloudflareEmailMessage } from './lib/mail/cloudflare-inbound';
import type { InboundDeps } from './lib/mail/inbound';
import { mailStoreFromEnv, type MailWorkerEnv } from './lib/mail/runtime';
import { createPersonalDataCipher } from './lib/personal-data/cipher';

/**
 * Punctul de intrare al Workerului: aplicația Astro (`fetch`), recepția e-mailurilor din Cloudflare Email Routing
 * (`email`) și sarcinile programate ale corespondenței (`scheduled`). Ultimele două nu au sesiune de utilizator și
 * folosesc cheia secretă Supabase.
 */
interface WorkerEnv extends MailWorkerEnv {
  SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  APP_CONFIG_ENCRYPTION_KEY?: string;
  PERSONAL_DATA_ENCRYPTION_KEY?: string;
}

interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

async function mailDeps(env: WorkerEnv): Promise<InboundDeps> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) throw new Error('Configurarea Supabase lipsește din Worker.');
  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(8000) }) },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  let store: InboundDeps['store'] = null;
  try {
    store = await mailStoreFromEnv(env, admin, env.APP_CONFIG_ENCRYPTION_KEY);
  } catch (error) {
    console.error('Stocarea corespondenței nu a putut fi încărcată', { message: error instanceof Error ? error.message : 'necunoscut' });
  }
  return {
    admin,
    store,
    cipher: env.PERSONAL_DATA_ENCRYPTION_KEY ? createPersonalDataCipher(env.PERSONAL_DATA_ENCRYPTION_KEY) : null,
    email: createEmailService(() => loadEmailProvider(() => admin, env.APP_CONFIG_ENCRYPTION_KEY)),
  };
}

export default {
  fetch: handle,

  async email(message: CloudflareEmailMessage, env: WorkerEnv): Promise<void> {
    let deps: InboundDeps;
    try {
      deps = await mailDeps(env);
    } catch (error) {
      console.error('Recepția e-mailului nu este configurată', { message: error instanceof Error ? error.message : 'necunoscut' });
      message.setReject('Mesajul nu a putut fi procesat momentan. Încercați din nou mai târziu.');
      return;
    }
    await handleCloudflareEmail(message, deps);
  },

  async scheduled(_controller: unknown, env: WorkerEnv, context: WaitUntilContext): Promise<void> {
    context.waitUntil(
      mailDeps(env)
        .then((deps) => runMailMaintenance(deps))
        .catch((error: unknown) => console.error('Sarcina programată a eșuat', { message: error instanceof Error ? error.message : 'necunoscut' })),
    );
  },
};
