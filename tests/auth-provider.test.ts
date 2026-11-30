import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAuthProvider } from '../src/lib/auth/supabase-provider';

describe('adaptor autentificare', () => {
  it('revalidează parola curentă înainte să o schimbe prin sesiunea utilizatorului', async () => {
    const signInWithPassword = vi.fn().mockResolvedValue({ error: null });
    const updateUser = vi.fn().mockResolvedValue({ error: null });
    const session = {
      auth: {
        getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'profil-test' } } }),
        signInWithPassword,
        updateUser,
      },
    } as unknown as SupabaseClient;
    const provider = createSupabaseAuthProvider(session, () => session);

    const result = await provider.changePassword('ParolaCurenta123', 'ParolaNoua456');

    expect(result).toBe('ok');
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: 'profil-test@auth.invalid',
      password: 'ParolaCurenta123',
    });
    expect(updateUser).toHaveBeenCalledWith({ password: 'ParolaNoua456' });
  });

  it('nu actualizează parola când verificarea celei curente eșuează', async () => {
    const signInWithPassword = vi.fn().mockResolvedValue({ error: { status: 400, code: 'invalid_credentials' } });
    const updateUser = vi.fn();
    const session = {
      auth: {
        getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: 'profil-test' } } }),
        signInWithPassword,
        updateUser,
      },
    } as unknown as SupabaseClient;
    const provider = createSupabaseAuthProvider(session, () => session);

    const result = await provider.changePassword('parola-gresita', 'ParolaNoua456');

    expect(result).toBe('invalid');
    expect(updateUser).not.toHaveBeenCalled();
  });
});