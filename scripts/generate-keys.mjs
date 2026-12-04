// Generează cheile noi pentru notificările push (VAPID) și blocarea aplicației: `npm run keys:generate`.
// Cheile se afișează doar în terminal (nu se scriu în fișiere): copiați-le în seif și apoi în secretele Workerului.
import { webcrypto as crypto } from 'node:crypto';

const toBase64Url = (bytes) => Buffer.from(bytes).toString('base64url');

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const vapidPublic = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
const vapidPrivate = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
const appLockKey = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

const line = '─'.repeat(72);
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
