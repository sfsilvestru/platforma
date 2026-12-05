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
  /** Verifică accesul la furnizor fără a trimite un mesaj (consola developer); aruncă `EmailDeliveryError`. */
  check?(): Promise<void>;
}

export class EmailDeliveryError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number | null,
    /** Eroare temporară (limită de trafic, indisponibilitate); mesajul poate fi retrimis mai târziu. */
    readonly retryable: boolean,
    /** Explicația furnizorului (fără date personale), doar pentru diagnosticul din consola developer. */
    readonly detail: string | null = null,
  ) {
    super(`${provider} a respins mesajul (${status === null ? 'fără răspuns' : `HTTP ${status}`})`);
    this.name = 'EmailDeliveryError';
  }
}

/** Mesaj de diagnostic pentru developer, cu indicații pentru cauzele frecvente. */
export function describeDeliveryError(error: EmailDeliveryError): string {
  const detail = error.detail ?? '';
  const status = error.status === null ? 'fără răspuns' : `HTTP ${error.status}`;
  let hint = '';
  if (error.provider === 'Brevo') {
    if (error.status === 401 && /\bip\b/i.test(detail)) {
      hint = 'Brevo blochează adresa IP a Workerului: în Brevo → Security → Authorised IPs dezactivați blocarea adreselor IP necunoscute (Workerele Cloudflare nu au IP fix).';
    } else if (error.status === 401) {
      hint = 'Cheia nu este acceptată: folosiți o cheie API v3 („xkeysib-…”, din SMTP & API → API Keys), nu cheia SMTP, și verificați că nu a fost revocată sau copiată incomplet.';
    } else if (error.status === 403) {
      hint = 'Contul Brevo nu are acces la trimiterea tranzacțională (cont neactivat, suspendat sau fără permisiuni pentru cheie).';
    } else if (error.status === 400 && /sender/i.test(detail)) {
      hint = 'Expeditorul nu este validat: autentificați domeniul în Brevo (Senders, Domains & Dedicated IPs) sau validați adresa expeditorului.';
    } else if (error.status === 400) {
      hint = 'Verificați adresa expeditorului (domeniul trebuie autentificat în Brevo) și destinatarul.';
    }
  } else if (error.provider === 'Cloudflare' && error.status === 0) {
    hint = 'Bindingul MAIL_SEND lipsește din Worker (vezi Ghiduri → schimbarea furnizorului).';
  }
  return [`${error.provider}: ${status}.`, detail && `Răspuns: „${detail}”.`, hint].filter(Boolean).join(' ');
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Trimiterea e-mailurilor nu este configurată sau este dezactivată.');
    this.name = 'EmailNotConfiguredError';
  }
}
