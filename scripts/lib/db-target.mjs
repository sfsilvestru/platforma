// Validări pure pentru scripts/db-push.mjs (testate în tests/db-target.test.ts).

export const ENVIRONMENTS = ['staging', 'production'];
// Marcajele puse de Supabase Dashboard în locul parolei (varianta nouă și cea veche).
export const PASSWORD_MARKERS = ['[YOUR-DATABASE-PASSWORD]', '[YOUR-PASSWORD]'];
const PROJECT_REF_RE = /^[a-z0-9]{20}$/;
const POOLER_HOST_RE = /^[a-z0-9-]+\.pooler\.supabase\.com$/;

/**
 * `npm run db:push:staging --dry-run` (fără `--`) nu transmite opțiunea scriptului, ci o setează ca
 * npm_config_dry_run. O tratăm tot ca previzualizare, ca să nu se aplice migrări din greșeală.
 */
export function parseArgs(argv, env = {}) {
  const [environment, ...rest] = argv;
  if (!ENVIRONMENTS.includes(environment)) {
    throw new Error(`Mediu invalid. Valori permise: ${ENVIRONMENTS.join(', ')}.`);
  }
  const unknown = rest.filter((arg) => arg !== '--dry-run');
  if (unknown.length > 0) throw new Error(`Argumente necunoscute: ${unknown.join(' ')}`);
  const viaNpmConfig = !rest.includes('--dry-run') && env.npm_config_dry_run === 'true';
  return { environment, dryRun: rest.includes('--dry-run') || viaNpmConfig, viaNpmConfig };
}

/** Parser minimal KEY=VALUE; ignoră comentariile. Nu citește și nu modifică process.env. */
export function parseEnvFile(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) throw new Error('Linie invalidă în fișierul de mediu.');
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    values[key] = value;
  }
  return values;
}

/**
 * Validează referința proiectului și URL-ul PostgreSQL (conexiune directă sau Session pooler).
 * Returnează URL-ul fără parolă și detaliile țintei.
 */
export function validateTarget(values) {
  const ref = values.SUPABASE_PROJECT_REF;
  const rawUrl = values.SUPABASE_DB_URL;
  if (!ref || !PROJECT_REF_RE.test(ref)) throw new Error('SUPABASE_PROJECT_REF lipsește sau are format invalid.');
  if (!rawUrl) throw new Error('SUPABASE_DB_URL lipsește.');
  const markers = PASSWORD_MARKERS.filter((m) => rawUrl.includes(m));
  const marker = markers[0];
  if (markers.length !== 1 || rawUrl.split(marker).length !== 2) {
    throw new Error(
      `SUPABASE_DB_URL trebuie să conțină exact o dată marcajul ${PASSWORD_MARKERS[0]} în locul parolei (așa cum este copiat din Supabase).`,
    );
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('SUPABASE_DB_URL nu este un URL valid.');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new Error('SUPABASE_DB_URL trebuie să folosească protocolul postgresql://.');
  }
  if (decodeURIComponent(url.password) !== marker) {
    throw new Error(`Marcajul ${marker} trebuie să fie în poziția parolei.`);
  }
  if (url.search || url.hash) throw new Error('SUPABASE_DB_URL nu trebuie să conțină parametri suplimentari.');

  const host = url.hostname.toLowerCase();
  const user = decodeURIComponent(url.username);
  let mode;
  if (host === `db.${ref}.supabase.co`) {
    if (user !== 'postgres') throw new Error('Conexiunea directă trebuie să folosească utilizatorul postgres.');
    mode = 'direct';
  } else if (POOLER_HOST_RE.test(host)) {
    if (user !== `postgres.${ref}`) throw new Error(`Poolerul trebuie să folosească utilizatorul postgres.${ref}.`);
    // Portul 6543 este Transaction pooler; migrările au nevoie de Session pooler.
    if (url.port === '6543') throw new Error('Portul 6543 (Transaction pooler) nu este permis; folosiți Session pooler (5432).');
    mode = 'session-pooler';
  } else {
    throw new Error('Gazda nu corespunde unei conexiuni Supabase permise pentru acest proiect.');
  }

  const port = Number(url.port || '5432');
  url.password = '';
  return { ref, host, port, mode, urlWithoutPassword: url.toString() };
}

/** Țintă Session pooler (port 5432) pentru același proiect și aceeași bază de date. */
export function sessionPoolerTarget(target, poolerHost) {
  if (!POOLER_HOST_RE.test(poolerHost)) throw new Error('Gazdă pooler invalidă.');
  const url = new URL(target.urlWithoutPassword);
  url.hostname = poolerHost;
  url.port = '5432';
  url.username = encodeURIComponent(`postgres.${target.ref}`);
  return { ...target, host: poolerHost, port: 5432, mode: 'session-pooler', urlWithoutPassword: url.toString() };
}

/** Calea opțională către certificatul CA Supabase, folosit pentru descoperirea poolerului. */
export function caCertPath(values) {
  const value = values.SUPABASE_DB_CA_CERT?.trim();
  return value ? value : null;
}
