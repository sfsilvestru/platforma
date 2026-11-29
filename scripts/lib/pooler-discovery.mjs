// Descoperirea Session pooler-ului pentru rețele fără IPv6. Euristică dependentă de Supabase, nu API oficial:
// se trimite doar utilizatorul (fără parolă), peste TLS verificat cu CA-ul Supabase; poolerul cere
// autentificare ('R') doar dacă proiectul există în regiunea respectivă.
import { resolve4 } from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';

export const POOLER_REGIONS = [
  'eu-central-1', 'eu-central-2', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-north-1',
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1',
  'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
];

export function candidatePoolerHosts() {
  return ['aws-0', 'aws-1'].flatMap((prefix) => POOLER_REGIONS.map((region) => `${prefix}-${region}.pooler.supabase.com`));
}

export async function hasIpv4(host) {
  try {
    return (await resolve4(host)).length > 0;
  } catch {
    return false;
  }
}

const SSL_REQUEST_CODE = 80877103;

function startupMessage(user) {
  const fields = Buffer.concat(['user', user, 'database', 'postgres'].map((value) => Buffer.from(`${value}\0`)));
  const body = Buffer.concat([Buffer.from([0, 3, 0, 0]), fields, Buffer.from([0])]);
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([length, body]);
}

/** true doar dacă TLS este valid (CA + nume gazdă) și poolerul cere autentificare pentru utilizator. */
export function probePooler(host, user, { ca, port = 5432, timeoutMs = 6000, servername = host } = {}) {
  return new Promise((resolveProbe) => {
    const socket = net.connect(port, host);
    let secure;
    const finish = (value) => {
      clearTimeout(timer);
      secure?.destroy();
      socket.destroy();
      resolveProbe(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('error', () => finish(false));
    socket.once('connect', () => {
      const request = Buffer.alloc(8);
      request.writeInt32BE(8);
      request.writeInt32BE(SSL_REQUEST_CODE, 4);
      socket.write(request);
    });
    socket.once('data', (answer) => {
      if (answer[0] !== 0x53) return finish(false);
      secure = tls.connect({ socket, servername, ca, rejectUnauthorized: true });
      secure.once('error', () => finish(false));
      secure.once('secureConnect', () => secure.write(startupMessage(user)));
      secure.once('data', (reply) => finish(reply[0] === 0x52));
    });
  });
}

export async function findSessionPooler(ref, { ca, concurrency = 6, timeoutMs = 6000, hosts = candidatePoolerHosts(), probe = probePooler } = {}) {
  const queue = [...hosts];
  let found = null;
  async function worker() {
    while (!found && queue.length > 0) {
      const host = queue.shift();
      if (await probe(host, `postgres.${ref}`, { ca, timeoutMs })) found ??= host;
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return found;
}
