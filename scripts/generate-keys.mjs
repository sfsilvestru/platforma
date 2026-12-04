// Generează cheile noi pentru notificările push (VAPID) și blocarea aplicației: `npm run keys:generate`;
// cheia de semnare a tokenurilor Realtime: `npm run keys:realtime`.
// Cheile se afișează doar în terminal (nu se scriu în fișiere): copiați-le în seif și apoi în secretele Workerului.
import { webcrypto as crypto, randomUUID } from 'node:crypto';

const toBase64Url = (bytes) => Buffer.from(bytes).toString('base64url');
const line = '─'.repeat(72);

if (process.argv[2] === 'realtime') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const jwk = { kty, crv, x, y, d, kid: randomUUID(), alg: 'ES256', use: 'sig', key_ops: ['sign', 'verify'] };
  console.log(`
${line}
Cheie de semnare pentru tokenurile Realtime (ES256) – câte una pentru fiecare mediu.
${line}

REALTIME_JWT_KEY    (secret; aceeași valoare se importă în Supabase)
${JSON.stringify(jwk)}
${line}
Unde se pune:
  • Supabase Dashboard → Project Settings → JWT Keys → cheie nouă „standby” / import cheie privată (JWK).
    Nu o faceți cheia curentă și nu o revocați.
  • Cloudflare → Worker → Settings → Variables and Secrets → Secret REALTIME_JWT_KEY → Deploy.
  • Local: .dev.vars, pe o singură linie: REALTIME_JWT_KEY='{"kty":...}'
${line}
`);
  process.exit(0);
}

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const vapidPublic = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
const vapidPrivate = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
const appLockKey = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

console.log(`
${line}
Chei noi pentru platforma Parohiei Sfântul Silvestru
Generați un set separat pentru fiecare mediu (staging, producție) și local.
${line}

VAPID_PUBLIC_KEY
${vapidPublic}

VAPID_PRIVATE_KEY   (secret)
${vapidPrivate}

APP_LOCK_KEY        (secret)
${appLockKey}

VAPID_SUBJECT       (completați voi)
mailto:adresa-de-contact-a-parohiei@exemplu.ro
${line}
Unde se pun:
  • Cloudflare Dashboard → Workers & Pages → workerul mediului → Settings → Variables and Secrets
    → Add → tip „Secret” pentru fiecare dintre cele patru nume de mai sus → Deploy.
  • Local: în .dev.vars, câte o linie NUME=valoare.
Observații:
  • Schimbarea cheilor VAPID anulează abonamentele existente; dispozitivele se reabonează automat
    la următoarea deschidere a aplicației (dacă notificările erau permise).
  • Schimbarea APP_LOCK_KEY cere alegerea din nou a modului de blocare pe fiecare dispozitiv.
  • Nu trimiteți cheile prin chat sau e-mail și nu le salvați în fișiere versionate.
${line}
`);
