import { handle } from '@astrojs/cloudflare/handler';
import { createClient } from '@supabase/supabase-js';
import { createSupabaseAuthProvider } from './lib/auth/supabase-provider';
import { createEmailService, loadEmailProvider } from './lib/email/service';
import { handleCloudflareEmail, runMailMaintenance, type CloudflareEmailMessage } from './lib/mail/cloudflare-inbound';
import type { InboundDeps } from './lib/mail/inbound';
import { mailStoreFromEnv, type MailWorkerEnv } from './lib/mail/runtime';
import { createPersonalDataCipher } from './lib/personal-data/cipher';

/**
 * Punctul de intrare al Workerului: aplicația Astro (`fetch`), recepția e-mailurilor din Cloudflare Email Routing
 * (`email`) și sarcinile programate (`scheduled`: întreținerea corespondenței și ștergerea definitivă a conturilor șterse
 * de utilizatori de peste 30 de zile). Ultimele două nu au sesiune de utilizator și folosesc cheia secretă Supabase.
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

async function purgeDeletedAccounts(deps: InboundDeps): Promise<void> {
  const { data, error } = await deps.admin.rpc('purge_self_deleted_accounts', { p_limit: 20 });
  if (error) throw new Error(`Conturile șterse nu au putut fi eliminate (${error.code})`);
  const auth = createSupabaseAuthProvider(deps.admin, () => deps.admin);
  for (const row of (data ?? []) as { auth_user_id: string }[]) {
    await auth.deleteAccount(row.auth_user_id).catch((accountError: unknown) => console.error('Ștergerea contului tehnic a eșuat', {
      message: accountError instanceof Error ? accountError.message : 'necunoscut',
    }));
  }
}

const ACCOUNT_PURGE_CRON = '30 3 * * *';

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

  async scheduled(controller: { cron?: string }, env: WorkerEnv, context: WaitUntilContext): Promise<void> {
    const daily = controller.cron === ACCOUNT_PURGE_CRON;
    context.waitUntil(
      mailDeps(env)
        .then((deps) => (daily ? purgeDeletedAccounts(deps) : runMailMaintenance(deps)))
        .catch((error: unknown) => console.error('Sarcina programată a eșuat', { message: error instanceof Error ? error.message : 'necunoscut' })),
    );
  },
};
