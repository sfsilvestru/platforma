import { buildMime, newMessageId } from '../mail/mime';
import { DEFAULT_SENDER_NAME } from './brevo';
import { EmailDeliveryError, type EmailProvider } from './provider';

export interface CloudflareEmailConfig {
  fromAddress: string;
  fromName: string;
}

/** Bindingul `send_email` al Workerului și constructorul `EmailMessage` din `cloudflare:email`. */
export interface CloudflareSendRuntime {
  send(from: string, to: string, raw: string): Promise<void>;
}

export function cloudflareConfigFromValues(values: Record<string, string> | null): CloudflareEmailConfig | null {
  if (!values?.fromAddress) return null;
  return { fromAddress: values.fromAddress.trim(), fromName: values.fromName?.trim() || DEFAULT_SENDER_NAME };
}

/**
 * Adaptor pentru Cloudflare Email Service (bindingul `MAIL_SEND`): mesajul MIME complet se construiește local.
 * Fără binding, trimiterea eșuează cu o eroare care nu se reia automat.
 */
export function createCloudflareProvider(config: CloudflareEmailConfig, loadRuntime: () => Promise<CloudflareSendRuntime | null>): EmailProvider {
  return {
    name: 'Cloudflare',
    async check() {
      if (!(await loadRuntime())) throw new EmailDeliveryError('Cloudflare', 0, false);
    },
    async send(message) {
      const runtime = await loadRuntime();
      if (!runtime) throw new EmailDeliveryError('Cloudflare', 0, false);
      const from = message.from ?? { address: config.fromAddress, name: config.fromName };
      const domain = from.address.split('@')[1];
      const raw = buildMime({
        from: { address: from.address, name: from.name || config.fromName },
        to: [{ address: message.to }],
        ...(message.replyTo ? { replyTo: { address: message.replyTo } } : {}),
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: message.attachments,
        messageId: message.headers?.['Message-ID'] ?? newMessageId(domain),
        inReplyTo: message.headers?.['In-Reply-To'] ?? null,
        references: message.headers?.References?.split(/\s+/) ?? [],
      });
      try {
        await runtime.send(from.address, message.to, new TextDecoder().decode(raw));
      } catch (error) {
        console.error('Cloudflare a refuzat mesajul', { name: error instanceof Error ? error.name : 'necunoscut' });
        throw new EmailDeliveryError('Cloudflare', null, false);
      }
    },
  };
}
