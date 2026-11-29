#!/usr/bin/env node
// Aplică migrările din supabase/migrations pe mediul ales, cu confirmare și parolă cerută ascuns.
// Utilizare: npm run db:preview:<staging|production> (previzualizare) sau npm run db:push:<staging|production>
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { caCertPath, parseArgs, parseEnvFile, sessionPoolerTarget, validateTarget } from './lib/db-target.mjs';
import { findSessionPooler, hasIpv4 } from './lib/pooler-discovery.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUPABASE_BIN = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'supabase.cmd' : 'supabase');
// CA public Supabase (Supabase Root 2021 CA), verificat la adăugare cu două surse independente.
const DEFAULT_CA_CERT = join(ROOT, 'scripts', 'certs', 'supabase-root-2021.crt');
const TCP_TIMEOUT_MS = 5000;

// 2 = utilizare/configurare greșită (nimic nu a fost contactat), 1 = anulare sau eșec la rulare.
function fail(message, code = 1) {
  console.error(`\n✖ ${message}`);
  process.exit(code);
}

function checkTcp(host, port) {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: TCP_TIMEOUT_MS });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => done({ ok: true }));
    socket.once('timeout', () => done({ ok: false, reason: 'timeout' }));
    socket.once('error', (error) => done({ ok: false, reason: error.code ?? 'eroare' }));
  });
}

async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Citește parola fără ecou; restaurează terminalul și la eroare sau Ctrl+C. */
function askHidden(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    let value = '';
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };
    const onData = (chunk) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          cleanup();
          reject(new Error('Anulat de utilizator.'));
          return;
        }
        if (char === '\r' || char === '\n' || char === '\u0004') {
          cleanup();
          resolve(value);
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    fail(`${error.message}\nUtilizare: npm run db:preview:<staging|production> sau npm run db:push:<staging|production>`, 2);
  }
  const { environment, dryRun, viaNpmConfig } = args;
  if (viaNpmConfig) {
    console.log('Notă: „--dry-run” a fost primit de npm, nu de script; se face doar previzualizare.');
    console.log(`Pentru previzualizare folosiți: npm run db:preview:${environment}`);
  }

  const envFile = join(ROOT, `.env.supabase.${environment}`);
  if (!existsSync(envFile)) fail(`Lipsește ${envFile}. Copiați .env.supabase.${environment}.example și completați-l.`, 2);

  let target;
  let ca;
  try {
    const values = parseEnvFile(readFileSync(envFile, 'utf8'));
    target = validateTarget(values);
    const caPath = caCertPath(values);
    const resolved = caPath ? (isAbsolute(caPath) ? caPath : join(ROOT, caPath)) : DEFAULT_CA_CERT;
    if (!existsSync(resolved)) throw new Error(`Certificatul CA lipsește: ${resolved}`);
    ca = readFileSync(resolved, 'utf8');
    if (!ca.includes('BEGIN CERTIFICATE')) throw new Error(`${resolved} nu este un certificat PEM.`);
  } catch (error) {
    fail(error.message, 2);
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('Este necesar un terminal interactiv.', 2);
  if (!existsSync(SUPABASE_BIN)) fail('Supabase CLI lipsește. Rulați npm ci.', 2);

  if (target.mode === 'direct' && !(await hasIpv4(target.host))) {
    // Conexiunea directă are doar IPv6; în rețele fără IPv6 trecem automat pe Session pooler (IPv4).
    console.log('Gazda directă nu are IPv4; se caută Session pooler-ul proiectului (fără parolă, TLS verificat)...');
    const poolerHost = await findSessionPooler(target.ref, { ca });
    if (!poolerHost) {
      fail('Session pooler-ul nu a fost găsit. Copiați URL-ul Session pooler din Supabase Dashboard -> Connect în SUPABASE_DB_URL.');
    }
    target = sessionPoolerTarget(target, poolerHost);
  }

  console.log('\nȚintă migrări Supabase');
  console.log(`  Mediu:     ${environment}`);
  console.log(`  Proiect:   ${target.ref}`);
  console.log(`  Gazdă:     ${target.host}:${target.port} (${target.mode})`);
  console.log(`  Operație:  ${dryRun ? 'previzualizare (--dry-run)' : 'APLICARE migrări'}\n`);

  if ((await ask(`Scrieți numele mediului (${environment}) pentru confirmare: `)) !== environment) {
    fail('Confirmare incorectă. Nu s-a modificat nimic.');
  }
  if (environment === 'production' && !dryRun) {
    if ((await ask(`PRODUCȚIE: scrieți referința proiectului (${target.ref}) pentru confirmare: `)) !== target.ref) {
      fail('Confirmare incorectă. Nu s-a modificat nimic.');
    }
  }

  const tcp = await checkTcp(target.host, target.port);
  if (!tcp.ok) {
    const hint =
      target.mode === 'direct'
        ? ' Dacă rețeaua nu are IPv6, folosiți URL-ul Session pooler din Supabase Dashboard -> Connect.'
        : ' Verificați rețeaua, DNS-ul și URL-ul din Supabase Dashboard.';
    fail(`Gazda ${target.host}:${target.port} nu este accesibilă (${tcp.reason}).${hint}`);
  }

  let password;
  try {
    password = await askHidden('Parola bazei de date PostgreSQL (nu cheia API): ');
  } catch (error) {
    fail(error.message);
  }
  if (!password) fail('Parola nu poate fi goală.');

  const cliArgs = ['db', 'push', `--remote=${target.urlWithoutPassword}`];
  if (dryRun) cliArgs.push('--dry-run');

  const child = spawn(SUPABASE_BIN, cliArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, PGPASSWORD: password },
  });
  password = undefined;

  child.on('error', (error) => fail(`Supabase CLI nu a putut porni: ${error.message}`));
  child.on('exit', (code, signal) => {
    if (signal) fail(`Supabase CLI a fost oprit (${signal}).`);
    if (code !== 0) fail(`Supabase CLI a eșuat (cod ${code}).`);
    console.log(dryRun ? '\n✔ Previzualizare finalizată.' : '\n✔ Migrările au fost aplicate.');
  });
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
