/**
 * Contractul furnizorului de e-mail. Restul aplicației trimite mesaje doar prin `EmailService`
 * (`Astro.locals.email`); furnizorul concret (azi Brevo) este un detaliu al adaptorului.
 */
export interface EmailAddress {
  address: string;
  name?: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Categorii pentru statisticile furnizorului (ex. `invitatie`, `notificare`); fără date personale. */
  tags?: string[];
  /** Expeditor diferit de cel implicit (ex. căsuța unui preot); domeniul trebuie autorizat la furnizor. */
  from?: EmailAddress;
  attachments?: readonly EmailAttachment[];
  /** Antete de conversație: `Message-ID`, `In-Reply-To`, `References`. */
  headers?: Record<string, string>;
}

export interface EmailProvider {
  readonly name: string;
  /** Aruncă `EmailDeliveryError` dacă furnizorul refuză mesajul. Acceptarea nu garantează livrarea. */
  send(message: EmailMessage): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number | null,
    /** Eroare temporară (limită de trafic, indisponibilitate); mesajul poate fi retrimis mai târziu. */
    readonly retryable: boolean,
  ) {
    super(`${provider} a respins mesajul (${status === null ? 'fără răspuns' : `HTTP ${status}`})`);
    this.name = 'EmailDeliveryError';
  }
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Trimiterea e-mailurilor nu este configurată sau este dezactivată.');
    this.name = 'EmailNotConfiguredError';
  }
}
