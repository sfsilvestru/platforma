import { isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthProvider } from './provider';

// Supabase cere e-mail sau telefon pentru fiecare cont. Adaptorul generează un identificator tehnic
// din ID-ul profilului (domeniu rezervat .invalid); nu este afișat și nu primește niciodată mesaje.
const TECHNICAL_EMAIL_DOMAIN = 'auth.invalid';

export function technicalEmail(profileId: string): string {
  return `${profileId}@${TECHNICAL_EMAIL_DOMAIN}`;
}

/**
 * Adaptor Supabase Auth. Invariant: contul tehnic al unui profil are același ID ca profilul
 * și e-mailul tehnic derivat din acesta.
 */
export function createSupabaseAuthProvider(session: SupabaseClient, admin: () => SupabaseClient): AuthProvider {
  return {
    async getSessionAuthUserId() {
      const { data } = await session.auth.getClaims();
      return data?.claims?.sub ?? null;
    },

    async signIn(profileId, password) {
      const { error } = await session.auth.signInWithPassword({ email: technicalEmail(profileId), password });
      if (!error) return 'ok';
      if (isAuthRetryableFetchError(error) || error.status === 429 || (error.status ?? 0) >= 500) {
        console.error('Supabase Auth indisponibil', { status: error.status, code: error.code });
        return 'unavailable';
      }
      return 'invalid';
    },

    async ensureAccount(profileId, password, authUserId) {
      const client = admin();
      if (authUserId) {
        const { error } = await client.auth.admin.updateUserById(authUserId, { password });
        if (error) throw new Error(`Actualizarea contului tehnic a eșuat (${error.code ?? error.status})`);
        return;
      }

      const { error } = await client.auth.admin.createUser({
        id: profileId,
        email: technicalEmail(profileId),
        password,
        email_confirm: true,
      });
      if (error) {
        if (error.code !== 'email_exists') {
          throw new Error(`Crearea contului tehnic a eșuat (${error.code ?? error.status})`);
        }
        // Contul a fost creat la o încercare anterioară, dar legătura nu s-a salvat.
        const { error: updateError } = await client.auth.admin.updateUserById(profileId, { password });
        if (updateError) throw new Error(`Actualizarea contului tehnic a eșuat (${updateError.code ?? updateError.status})`);
      }

      const { error: linkError } = await client.rpc('link_auth_user', { p_profile: profileId, p_auth_user: profileId });
      if (linkError) throw new Error(`Legarea contului tehnic a eșuat (${linkError.code})`);
    },

    async signOut() {
      await session.auth.signOut({ scope: 'local' });
    },
  };
}
