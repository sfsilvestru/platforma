const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 10_000;

export interface EmailConfig {
  apiKey: string;
  fromAddress: string;
  fromName: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Trimite un e-mail tranzacțional prin Brevo. Acceptarea de către Brevo nu garantează livrarea. */
export async function sendEmail(config: EmailConfig, message: EmailMessage, fetchImpl: typeof fetch = fetch): Promise<void> {
  const response = await fetchImpl(BREVO_ENDPOINT, {
    method: 'POST',
    headers: { 'api-key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: config.fromAddress, name: config.fromName },
      to: [{ email: message.to }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Brevo a respins mesajul (HTTP ${response.status})`);
}

export function emailConfigFromValues(values: Record<string, string> | null): EmailConfig | null {
  if (!values?.apiKey || !values.fromAddress) return null;
  return {
    apiKey: values.apiKey,
    fromAddress: values.fromAddress,
    fromName: values.fromName?.trim() || 'Parohia Sfântul Silvestru',
  };
}
