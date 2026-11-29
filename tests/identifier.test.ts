import { describe, expect, it } from 'vitest';
import { normalizePhone, parseLoginIdentifier } from '../src/lib/auth/identifier';

describe('parseLoginIdentifier', () => {
  it('recunoaște ID-ul de cont', () => {
    expect(parseLoginIdentifier(' 100001 ')).toEqual({ kind: 'account_id', accountId: '100001' });
    expect(parseLoginIdentifier('012345')).toBeNull();
  });

  it('recunoaște e-mailul și îl normalizează', () => {
    expect(parseLoginIdentifier('  Maria@Example.TEST ')).toEqual({ kind: 'email', email: 'maria@example.test' });
  });

  it('respinge e-mailuri invalide', () => {
    expect(parseLoginIdentifier('maria@')).toBeNull();
    expect(parseLoginIdentifier('a b@example.test')).toBeNull();
  });

  it('recunoaște numere de telefon românești în mai multe formate', () => {
    for (const input of ['0722 123 456', '0722-123-456', '+40722123456', '0040 722 123 456', '40722123456']) {
      expect(parseLoginIdentifier(input)).toEqual({ kind: 'phone', phone: '+40722123456' });
    }
  });

  it('tratează orice alt text ca nume vizual', () => {
    expect(parseLoginIdentifier('Maria P.')).toEqual({ kind: 'name', name: 'Maria P.' });
    expect(parseLoginIdentifier('Ion 2')).toEqual({ kind: 'name', name: 'Ion 2' });
  });

  it('respinge valori goale, prea scurte sau prea lungi', () => {
    expect(parseLoginIdentifier('   ')).toBeNull();
    expect(parseLoginIdentifier('a')).toBeNull();
    expect(parseLoginIdentifier('x'.repeat(81))).toBeNull();
  });

  it('respinge numere de telefon invalide', () => {
    expect(parseLoginIdentifier('12345')).toBeNull();
    expect(normalizePhone('07-22')).toBeNull();
  });
});
