import { MailStorageUnavailableError, type MailObjectStore } from './storage';

/**
 * Adaptor pentru orice stocare compatibilă S3 (Amazon S3, Cloudflare R2 cu cheie de acces, alți furnizori), cu
 * semnătura AWS Signature V4 calculată local (fără dependențe). Adresare de tip cale: `<endpoint>/<bucket>/<cheie>`.
 */
export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const encoder = new TextEncoder();
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TIMEOUT_MS = 30_000;

function copy(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(data.byteLength);
  result.set(data);
  return result;
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : copy(data)));
}

async function hmac(key: Uint8Array<ArrayBuffer> | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data));
}

/** Codificarea RFC 3986 a unui segment de cale sau a unui parametru (S3 nu codifică de două ori). */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export interface AwsSignInput {
  method: string;
  url: URL;
  region: string;
  service: string;
  accessKeyId: string;
  secretAccessKey: string;
  headers?: Record<string, string>;
  payloadHash: string;
  date: Date;
}

/** Antetele semnate (inclusiv `host` și `authorization`) pentru o cerere AWS Signature V4. */
export async function signAwsV4(input: AwsSignInput): Promise<Record<string, string>> {
  const amzDate = input.date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) headers[name.toLowerCase()] = value;
  Object.assign(headers, { host: input.url.host, 'x-amz-content-sha256': input.payloadHash, 'x-amz-date': amzDate });

  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = [...input.url.searchParams]
    .map(([name, value]) => `${encodeRfc3986(name)}=${encodeRfc3986(value)}`)
    .sort()
    .join('&');
  const canonicalRequest = [input.method, input.url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, input.payloadHash].join('\n');
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');

  let key = await hmac(encoder.encode(`AWS4${input.secretAccessKey}`), day);
  for (const part of [input.region, input.service, 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function r2Endpoint(accountId: string): string {
  return `https://${accountId.toLowerCase()}.r2.cloudflarestorage.com`;
}

export function createS3Store(config: S3Config, fetchImpl: typeof fetch = fetch): MailObjectStore {
  const base = new URL(`${config.endpoint.replace(/\/+$/, '')}/`);
  const objectUrl = (key: string) => new URL(`${encodeRfc3986(config.bucket)}/${key.split('/').map(encodeRfc3986).join('/')}`, base);

  async function request(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Uint8Array): Promise<Response> {
    const url = objectUrl(key);
    const headers = await signAwsV4({
      method,
      url,
      region: config.region,
      service: 's3',
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      headers: body ? { 'content-type': 'application/octet-stream' } : {},
      payloadHash: body ? await sha256Hex(body) : EMPTY_SHA256,
      date: new Date(),
    });
    // `Host` îl stabilește `fetch`; a fost doar semnat.
    delete headers.host;
    try {
      return await fetchImpl(url, { method, headers, body: body ? copy(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new MailStorageUnavailableError('serviciul S3 nu răspunde');
    }
  }

  const refused = async (response: Response, operation: string) => {
    await response.body?.cancel();
    return new MailStorageUnavailableError(`S3 a refuzat ${operation} (HTTP ${response.status})`);
  };

  return {
    async put(key, data) {
      const response = await request('PUT', key, data);
      if (!response.ok) throw await refused(response, 'salvarea');
      await response.body?.cancel();
    },
    async get(key) {
      const response = await request('GET', key);
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) throw await refused(response, 'citirea');
      return new Uint8Array(await response.arrayBuffer());
    },
    async delete(keys) {
      for (let offset = 0; offset < keys.length; offset += 10) {
        await Promise.all(keys.slice(offset, offset + 10).map(async (key) => {
          const response = await request('DELETE', key);
          if (!response.ok && response.status !== 404) throw await refused(response, 'ștergerea');
          await response.body?.cancel();
        }));
      }
    },
  };
}
