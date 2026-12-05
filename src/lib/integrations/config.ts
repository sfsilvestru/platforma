import type { SupabaseClient } from '@supabase/supabase-js';

export const INTEGRATIONS = [
  {
    key: 'oauth.google',
    label: 'Google OAuth',
    fields: [
      { key: 'clientId', label: 'Client ID', secret: false },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
    required: ['clientId', 'clientSecret'],
  },
  {
    key: 'oauth.facebook',
    label: 'Facebook OAuth',
    fields: [
      { key: 'clientId', label: 'App ID', secret: false },
      { key: 'clientSecret', label: 'App secret', secret: true },
    ],
    required: ['clientId', 'clientSecret'],
  },
  {
    key: 'email.brevo',
    label: 'E-mail prin Brevo',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true },
      { key: 'fromAddress', label: 'Adresă expeditor implicită', secret: false },
      { key: 'fromName', label: 'Nume expeditor', secret: false },
    ],
    required: ['apiKey', 'fromAddress'],
  },
  {
    key: 'email.cloudflare',
    label: 'E-mail prin Cloudflare Email Service',
    fields: [
      { key: 'fromAddress', label: 'Adresă expeditor implicită', secret: false },
      { key: 'fromName', label: 'Nume expeditor', secret: false },
    ],
    required: ['fromAddress'],
  },
  {
    key: 'storage.cloudinary',
    label: 'Stocare foto Cloudinary',
    fields: [
      { key: 'cloudName', label: 'Cloud name', secret: false },
      { key: 'apiKey', label: 'API key', secret: false },
      { key: 'apiSecret', label: 'API secret', secret: true },
    ],
    required: ['cloudName', 'apiKey', 'apiSecret'],
  },
  {
    key: 'storage.r2',
    label: 'Stocare obiecte Cloudflare R2',
    fields: [
      { key: 'accountId', label: 'Account ID', secret: false },
      { key: 'bucket', label: 'Nume bucket', secret: false },
      { key: 'accessKeyId', label: 'Access key ID', secret: false },
      { key: 'secretAccessKey', label: 'Secret access key', secret: true },
    ],
    required: ['accountId', 'bucket', 'accessKeyId', 'secretAccessKey'],
  },
  {
    key: 'mail_dns.cloudflare',
    label: 'Cloudflare (DNS și Email Routing)',
    fields: [
      { key: 'apiToken', label: 'API token', secret: true },
      { key: 'accountId', label: 'Account ID', secret: false },
      { key: 'zoneId', label: 'Zone ID (domeniul parohiei)', secret: false },
      { key: 'workerName', label: 'Numele Workerului (pentru rutare)', secret: false },
    ],
    required: ['apiToken', 'accountId', 'zoneId'],
  },
  {
    key: 'mail_storage.r2_binding',
    label: 'Cloudflare R2 prin binding (MAIL_STORAGE)',
    fields: [],
    required: [],
  },
  {
    key: 'mail_storage.r2',
    label: 'Cloudflare R2 cu cheie de acces',
    fields: [
      { key: 'accountId', label: 'Account ID', secret: false },
      { key: 'bucket', label: 'Nume bucket', secret: false },
      { key: 'accessKeyId', label: 'Access key ID', secret: false },
      { key: 'secretAccessKey', label: 'Secret access key', secret: true },
    ],
    required: ['accountId', 'bucket', 'accessKeyId', 'secretAccessKey'],
  },
  {
    key: 'mail_storage.s3',
    label: 'Stocare compatibilă S3',
    fields: [
      { key: 'endpoint', label: 'Endpoint (https://…)', secret: false },
      { key: 'region', label: 'Regiune', secret: false },
      { key: 'bucket', label: 'Nume bucket', secret: false },
      { key: 'accessKeyId', label: 'Access key ID', secret: false },
      { key: 'secretAccessKey', label: 'Secret access key', secret: true },
    ],
    required: ['endpoint', 'region', 'bucket', 'accessKeyId', 'secretAccessKey'],
  },
] as const;

export type IntegrationKey = (typeof INTEGRATIONS)[number]['key'];
export type IntegrationValues = Record<string, string>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeBase64(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeBase64(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function toArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

async function getCryptoKey(encodedKey: string, usage: KeyUsage[]): Promise<CryptoKey> {
  let rawKey: Uint8Array;
  try {
    rawKey = decodeBase64(encodedKey);
  } catch {
    throw new Error('Cheia de criptare nu este configurată corect.');
  }
  if (rawKey.byteLength !== 32) throw new Error('Cheia de criptare trebuie să conțină 32 de octeți în Base64.');
  return crypto.subtle.importKey('raw', toArrayBuffer(rawKey), { name: 'AES-GCM' }, false, usage);
}

export async function encryptIntegrationConfig(encodedKey: string, values: IntegrationValues): Promise<string> {
  const key = await getCryptoKey(encodedKey, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(JSON.stringify(values)),
  );
  return `v1.${encodeBase64(iv)}.${encodeBase64(new Uint8Array(encrypted))}`;
}

export async function decryptIntegrationConfig(encodedKey: string, payload: string): Promise<IntegrationValues> {
  const [version, encodedIv, encodedCiphertext, extra] = payload.split('.');
  if (version !== 'v1' || !encodedIv || !encodedCiphertext || extra !== undefined) {
    throw new Error('Formatul configurării criptate nu este recunoscut.');
  }
  const key = await getCryptoKey(encodedKey, ['decrypt']);
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(decodeBase64(encodedIv)) },
      key,
      toArrayBuffer(decodeBase64(encodedCiphertext)),
    );
    const value = JSON.parse(decoder.decode(plaintext)) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const entries = Object.entries(value);
    if (entries.some(([field, item]) => !field || typeof item !== 'string')) throw new Error();
    return Object.fromEntries(entries) as IntegrationValues;
  } catch {
    throw new Error('Configurarea nu poate fi decriptată. Verificați cheia master.');
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CLOUDFLARE_ID_RE = /^[0-9a-f]{32}$/i;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const WORKER_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isHttpsEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Motivul pentru care configurarea nu poate fi salvată sau `null`. Mesajele nu conțin valorile introduse. */
export function integrationProblem(key: IntegrationKey, values: IntegrationValues): string | null {
  const definition = INTEGRATIONS.find((integration) => integration.key === key);
  if (!definition) return 'Integrare necunoscută.';
  if ((definition.required as readonly string[]).some((field) => !values[field]?.trim())) {
    return 'Completați toate câmpurile obligatorii înainte de salvare.';
  }
  const value = (field: string) => values[field]?.trim() ?? '';
  if (key.startsWith('email.') && !EMAIL_RE.test(value('fromAddress'))) return 'Adresa expeditorului nu este validă.';
  if (key === 'email.brevo' && /^xsmtpsib-/i.test(value('apiKey'))) {
    return 'Ați introdus cheia SMTP Brevo („xsmtpsib-…”). Platforma folosește API-ul: în Brevo → SMTP & API → API Keys generați o cheie „xkeysib-…”.';
  }
  if ((key === 'mail_storage.r2' || key === 'mail_dns.cloudflare') && !CLOUDFLARE_ID_RE.test(value('accountId'))) {
    return 'Account ID trebuie să aibă 32 de caractere hexazecimale (Cloudflare → pagina contului).';
  }
  if (key === 'mail_dns.cloudflare') {
    if (!CLOUDFLARE_ID_RE.test(value('zoneId'))) return 'Zone ID trebuie să aibă 32 de caractere hexazecimale (Cloudflare → domeniu → Overview).';
    if (value('workerName') && !WORKER_NAME_RE.test(value('workerName'))) return 'Numele Workerului conține doar litere mici, cifre și „-”.';
  }
  if (key.startsWith('mail_storage.') && definition.required.length && !BUCKET_RE.test(value('bucket'))) {
    return 'Numele bucketului nu este valid.';
  }
  if (key === 'mail_storage.s3') {
    if (!isHttpsEndpoint(value('endpoint'))) return 'Endpointul trebuie să fie o adresă https:// fără parametri.';
    if (!/^[a-z0-9-]{1,32}$/.test(value('region'))) return 'Regiunea nu este validă (ex. auto, eu-central-1).';
  }
  return null;
}

export function integrationIsComplete(key: IntegrationKey, values: IntegrationValues): boolean {
  return integrationProblem(key, values) === null;
}

export async function loadIntegrationConfig(
  supabase: SupabaseClient,
  key: IntegrationKey,
  encryptionKey: string | undefined,
): Promise<IntegrationValues | null> {
  const { data, error } = await supabase.rpc('get_integration_config', { p_key: key });
  if (error) {
    if (error.code === '42501') throw new Error('Nu aveți permisiunea pentru această configurare.');
    throw new Error('Configurarea integrării nu este disponibilă.');
  }
  if (typeof data !== 'string' || !data) return null;
  if (!encryptionKey) throw new Error('Cheia de criptare a integrărilor nu este configurată.');
  return decryptIntegrationConfig(encryptionKey, data);
}