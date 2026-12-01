import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptIntegrationConfig, integrationIsComplete, type IntegrationKey, type IntegrationValues } from '../integrations/config';
import { brevoConfigFromValues, createBrevoProvider } from './brevo';
import { cloudflareConfigFromValues, createCloudflareProvider } from './cloudflare';
import { EmailNotConfiguredError, type EmailMessage, type EmailProvider } from './provider';
import { loadCloudflareSend } from '../mail/runtime';

/**
 * Furnizorii disponibili, după cheia integrării din consola developer. Pentru alt furnizor: adaptor nou
 * (interfața `EmailProvider`), integrare nouă în `INTEGRATIONS` și în `integration_configs` (migrare) și o intrare aici.
 */
export const EMAIL_PROVIDERS: Partial<Record<IntegrationKey, (values: IntegrationValues) => EmailProvider | null>> = {
  'email.brevo': (values) => {
    const config = brevoConfigFromValues(values);
    return config ? createBrevoProvider(config) : null;
  },
  'email.cloudflare': (values) => {
    const config = cloudflareConfigFromValues(values);
    return config ? createCloudflareProvider(config, loadCloudflareSend) : null;
  },
};

export interface EmailService {
  isConfigured(): Promise<boolean>;
  /** Aruncă `EmailNotConfiguredError` fără furnizor activ sau `EmailDeliveryError` dacă mesajul este refuzat. */
  send(message: EmailMessage): Promise<void>;
}

/** Furnizorul se încarcă o singură dată pe cerere și doar dacă se trimite efectiv un e-mail. */
export function createEmailService(loadProvider: () => Promise<EmailProvider | null>): EmailService {
  let provider: Promise<EmailProvider | null> | undefined;
  const getProvider = () =>
    (provider ??= loadProvider().catch((error: unknown) => {
      console.error('Furnizorul de e-mail nu a putut fi încărcat', { message: error instanceof Error ? error.message : 'necunoscut' });
      return null;
    }));

  return {
    async isConfigured() {
      return (await getProvider()) !== null;
    },
    async send(message) {
      const active = await getProvider();
      if (!active) throw new EmailNotConfiguredError();
      await active.send(message);
    },
  };
}

/**
 * Citește integrarea de e-mail activă (doar server, cu cheia secretă: trimiterea este o acțiune a platformei,
 * autorizată de operația care o declanșează) și construiește furnizorul.
 */
export async function loadEmailProvider(admin: () => SupabaseClient, encryptionKey: string | undefined): Promise<EmailProvider | null> {
  if (!encryptionKey) return null;
  const { data, error } = await admin().rpc('active_email_integration');
  if (error) throw new Error(`Configurarea e-mailului nu este disponibilă (${error.code ?? 'necunoscut'})`);
  const row = (data as { key: IntegrationKey; encrypted_config: string }[] | null)?.[0];
  const factory = row ? EMAIL_PROVIDERS[row.key] : undefined;
  if (!row || !factory) return null;
  const values = await decryptIntegrationConfig(encryptionKey, row.encrypted_config);
  return integrationIsComplete(row.key, values) ? factory(values) : null;
}
