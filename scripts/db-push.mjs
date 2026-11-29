#!/usr/bin/env node
// Aplică migrările din supabase/migrations pe mediul ales, cu confirmare și parolă cerută ascuns.
// Utilizare: npm run db:push:<staging|production> [-- --dry-run]
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnvFile, validateTarget } from './lib/db-target.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUPABASE_BIN = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'supabase.cmd' : 'supabase');
const TCP_TIMEOUT_MS = 5000;

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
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
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }
  const { environment, dryRun } = args;

  const envFile = join(ROOT, `.env.supabase.${environment}`);
  if (!existsSync(envFile)) fail(`Lipsește ${envFile}. Copiați .env.supabase.${environment}.example și completați-l.`);

  let target;
  try {
    target = validateTarget(parseEnvFile(readFileSync(envFile, 'utf8')));
  } catch (error) {
    fail(error.message);
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('Este necesar un terminal interactiv.');
  if (!existsSync(SUPABASE_BIN)) fail('Supabase CLI lipsește. Rulați npm ci.');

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
