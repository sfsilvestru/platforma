import { describe, expect, it } from 'vitest';
import {
  createDeveloperSessionToken,
  DEVELOPER_SESSION_TTL_SECONDS,
  verifyDeveloperSessionToken,
} from '../src/lib/auth/developer-session';
import { isAllowedWhenReadOnly } from '../src/lib/permissions/routes';

const CREDS = { username: 'dev-test', password: 'parola-dev-12345' };
const NOW = 1_800_000_000;

describe('sesiunea de urgență a developerului', () => {
  it('este validă până la expirare', async () => {
    const token = await createDeveloperSessionToken(CREDS, NOW);
    expect(await verifyDeveloperSessionToken(token, CREDS, NOW + 10)).toBe(true);
    expect(await verifyDeveloperSessionToken(token, CREDS, NOW + DEVELOPER_SESSION_TTL_SECONDS)).toBe(false);
  });

  it('devine invalidă la schimbarea credențialelor', async () => {
    const token = await createDeveloperSessionToken(CREDS, NOW);
    expect(await verifyDeveloperSessionToken(token, { ...CREDS, password: 'alta-parola-123' }, NOW)).toBe(false);
    expect(await verifyDeveloperSessionToken(token, { ...CREDS, username: 'alt-dev' }, NOW)).toBe(false);
  });

  it('respinge tokenuri modificate sau malformate', async () => {
    const token = await createDeveloperSessionToken(CREDS, NOW);
    const [body, signature] = token.split('.');
    const forged = btoa(JSON.stringify({ v: 1, sub: 'developer', iat: NOW, exp: NOW + 10 ** 9 }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await verifyDeveloperSessionToken(`${forged}.${signature}`, CREDS, NOW)).toBe(false);
    expect(await verifyDeveloperSessionToken(`${body}.`, CREDS, NOW)).toBe(false);
    expect(await verifyDeveloperSessionToken(`${token}.x`, CREDS, NOW)).toBe(false);
    expect(await verifyDeveloperSessionToken('nu-e-token', CREDS, NOW)).toBe(false);
    expect(await verifyDeveloperSessionToken(undefined, CREDS, NOW)).toBe(false);
  });
});

describe('modul doar citire', () => {
  it('permite doar citirea și ieșirea din cont', () => {
    expect(isAllowedWhenReadOnly('GET', '/admin/developer')).toBe(true);
    expect(isAllowedWhenReadOnly('HEAD', '/avizier')).toBe(true);
    expect(isAllowedWhenReadOnly('POST', '/api/auth/logout')).toBe(true);
    expect(isAllowedWhenReadOnly('POST', '/api/developer/functie')).toBe(false);
    expect(isAllowedWhenReadOnly('PUT', '/api/developer/functie-utilizator')).toBe(false);
    expect(isAllowedWhenReadOnly('DELETE', '/avizier')).toBe(false);
  });
});
