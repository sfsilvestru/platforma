import { MAX_INBOUND_BYTES } from './mime';
import { processInbound, processMailOutbox, processMailTrash, type InboundDeps } from './inbound';

/** Adaptorul de recepție pentru Cloudflare Email Routing (handlerul `email()` al Workerului). */
export interface CloudflareEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  readonly headers: Headers;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

/** DMARC trecut, raportat de Cloudflare pentru domeniul din `From`. */
export function hasCloudflareDmarcPass(headers: Headers, address: string): boolean {
  const result = headers.get('authentication-results') ?? '';
  const domain = address.trim().toLowerCase().split('@')[1];
  if (!domain || !/^\s*mx\.cloudflare\.net\s*;/i.test(result)) return false;
  // Doar primul rezultat (adăugat de Cloudflare); cele următoare pot veni de la expeditor.
  const first = result.split(/,\s*(?=[a-z0-9.-]+\s*;)/i)[0];
  const dmarc = first.split(';').slice(1).find((part) => /^\s*dmarc=/i.test(part));
  return Boolean(dmarc && /^\s*dmarc=pass(?:\s|$)/i.test(dmarc)
    && new RegExp(`\\bheader\\.from=${domain.replace(/\./g, '\\.')}(?=\\s|;|$)`, 'i').test(dmarc));
}

export async function readLimited(stream: ReadableStream<Uint8Array>, maximum: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      throw new Error('Mesaj prea mare.');
    }
    chunks.push(value);
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function forward(message: CloudflareEmailMessage, address: string): Promise<boolean> {
  try {
    await message.forward(address);
    return true;
  } catch (error) {
    // Cloudflare redirecționează doar către destinații verificate în Email Routing.
    console.error('Redirecționarea Cloudflare a eșuat', { name: error instanceof Error ? error.name : 'necunoscut' });
    return false;
  }
}

export async function handleCloudflareEmail(message: CloudflareEmailMessage, deps: InboundDeps): Promise<void> {
  let outcome;
  try {
    outcome = await processInbound(deps, {
      from: message.from,
      to: message.to,
      size: message.rawSize,
      authenticated: hasCloudflareDmarcPass(message.headers, message.from),
      readRaw: () => readLimited(message.raw, MAX_INBOUND_BYTES),
    });
  } catch (error) {
    console.error('E-mailul primit nu a putut fi procesat', { message: error instanceof Error ? error.message : 'necunoscut' });
    message.setReject('Mesajul nu a putut fi procesat momentan. Încercați din nou mai târziu.');
    return;
  }
  if (outcome.action === 'reject') {
    message.setReject(outcome.reason);
  } else if (outcome.action === 'forward-only') {
    let delivered = false;
    for (const address of outcome.forwardTo) delivered = (await forward(message, address)) || delivered;
    if (!delivered) message.setReject('Mesajul nu a putut fi livrat.');
  } else if (outcome.action === 'stored' || outcome.action === 'duplicate') {
    for (const address of outcome.forwardTo) await forward(message, address);
  }
}

/** Sarcina programată (Cron Trigger): curățarea stocării și coada anunțurilor. */
export async function runMailMaintenance(deps: InboundDeps): Promise<void> {
  for (const [name, task] of [
    ['curățare', () => (deps.store ? processMailTrash(deps.admin, deps.store) : Promise.resolve(0))],
    ['anunțuri', () => processMailOutbox(deps)],
  ] as const) {
    try {
      await task();
    } catch (error) {
      console.error(`Sarcina programată „${name}” a eșuat`, { message: error instanceof Error ? error.message : 'necunoscut' });
    }
  }
}
