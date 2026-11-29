import { describe, expect, it } from 'vitest';
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  integrationIsComplete,
  type IntegrationValues,
} from '../src/lib/integrations/config';

const encryptionKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(17)));

describe('configurări de integrări', () => {
  it('criptează valori cu IV aleator și le decriptează doar cu cheia corectă', async () => {
    const values: IntegrationValues = { apiKey: 'cheie-fictiva', fromAddress: 'test@example.test' };
    const first = await encryptIntegrationConfig(encryptionKey, values);
    const second = await encryptIntegrationConfig(encryptionKey, values);

    expect(first).not.toBe(second);
    expect(first).toMatch(/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(await decryptIntegrationConfig(encryptionKey, first)).toEqual(values);
    await expect(decryptIntegrationConfig(btoa(String.fromCharCode(...new Uint8Array(32).fill(18))), first))
      .rejects.toThrow(/nu poate fi decriptată/);
  });

  it('respinge chei de dimensiune greșită și payload-uri alterate', async () => {
    await expect(encryptIntegrationConfig('cheie-invalida', { value: 'test' }))
      .rejects.toThrow(/32 de octeți/);
    const payload = await encryptIntegrationConfig(encryptionKey, { value: 'test' });
    const tampered = `${payload.slice(0, -4)}AAAA`;
    await expect(decryptIntegrationConfig(encryptionKey, tampered)).rejects.toThrow(/nu poate fi decriptată/);
  });

  it('validează câmpurile necesare fără a expune credențiale', () => {
    expect(integrationIsComplete('oauth.google', { clientId: 'id', clientSecret: 'secret' })).toBe(true);
    expect(integrationIsComplete('oauth.google', { clientId: 'id', clientSecret: '' })).toBe(false);
    expect(integrationIsComplete('email.brevo', { apiKey: 'key', fromAddress: 'not-an-email' })).toBe(false);
    expect(integrationIsComplete('storage.r2', {
      accountId: 'account', bucket: 'bucket', accessKeyId: 'access', secretAccessKey: 'secret',
    })).toBe(true);
  });
});