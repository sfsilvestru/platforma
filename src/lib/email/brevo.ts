import { EmailDeliveryError, type EmailProvider } from './provider';
import { toBase64 } from '../mail/mime';

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 20_000;
export const DEFAULT_SENDER_NAME = 'Parohia Sfântul Silvestru';

export interface BrevoConfig {
  apiKey: string;
  fromAddress: string;
  fromName: string;
}

export function brevoConfigFromValues(values: Record<string, string> | null): BrevoConfig | null {
  if (!values?.apiKey || !values.fromAddress) return null;
  return {
    apiKey: values.apiKey,
    fromAddress: values.fromAddress,
    fromName: values.fromName?.trim() || DEFAULT_SENDER_NAME,
  };
}

/** Adaptor pentru API-ul tranzacțional Brevo (`POST /v3/smtp/email`). */
export function createBrevoProvider(config: BrevoConfig, fetchImpl: typeof fetch = fetch): EmailProvider {
  return {
    name: 'Brevo',
    async send(message) {
      let response: Response;
      try {
        response = await fetchImpl(BREVO_ENDPOINT, {
          method: 'POST',
          headers: { 'api-key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            sender: message.from
              ? { email: message.from.address, name: message.from.name || config.fromName }
              : { email: config.fromAddress, name: config.fromName },
            to: [{ email: message.to }],
            ...(message.replyTo ? { replyTo: { email: message.replyTo } } : {}),
            subject: message.subject,
            htmlContent: message.html,
            textContent: message.text,
            ...(message.tags?.length ? { tags: message.tags } : {}),
            ...(message.attachments?.length
              ? { attachment: message.attachments.map((file) => ({ name: file.filename, content: toBase64(file.content) })) }
              : {}),
            ...(message.headers ? { headers: message.headers } : {}),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new EmailDeliveryError('Brevo', null, true);
      }
      if (!response.ok) throw new EmailDeliveryError('Brevo', response.status, response.status === 429 || response.status >= 500);
    },
  };
}
