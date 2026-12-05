import { isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import { AccountError, type AuthProvider } from './provider';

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
      const accountError = (operation: string, error: { code?: string; status?: number }) =>
        new AccountError(error.code ?? 'unknown', `${operation} contului tehnic a eșuat (${error.code ?? error.status})`);

      if (authUserId) {
        const { error } = await client.auth.admin.updateUserById(authUserId, { password });
        if (error) throw accountError('Actualizarea', error);
        return;
      }

      const { error } = await client.auth.admin.createUser({
        id: profileId,
        email: technicalEmail(profileId),
        password,
        email_confirm: true,
      });
      if (error) {
        if (error.code !== 'email_exists') throw accountError('Crearea', error);
        // Contul a fost creat la o încercare anterioară, dar legătura nu s-a salvat.
        const { error: updateError } = await client.auth.admin.updateUserById(profileId, { password });
        if (updateError) throw accountError('Actualizarea', updateError);
      }

      const { error: linkError } = await client.rpc('link_auth_user', { p_profile: profileId, p_auth_user: profileId });
      if (linkError) throw accountError('Legarea', linkError);
    },

    async changePassword(currentPassword, newPassword) {
      const authUserId = await this.getSessionAuthUserId();
      if (!authUserId) return 'unavailable';

      const isUnavailable = (error: { status?: number }) =>
        isAuthRetryableFetchError(error) || error.status === 429 || (error.status ?? 0) >= 500;
      const { error: verificationError } = await session.auth.signInWithPassword({
        email: technicalEmail(authUserId),
        password: currentPassword,
      });
      if (verificationError) return isUnavailable(verificationError) ? 'unavailable' : 'invalid';

      const { error: updateError } = await session.auth.updateUser({ password: newPassword });
      if (updateError) return isUnavailable(updateError) ? 'unavailable' : 'invalid';
      return 'ok';
    },

    async verifyPassword(password) {
      const authUserId = await this.getSessionAuthUserId();
      if (!authUserId) return 'unavailable';
      const { error } = await session.auth.signInWithPassword({ email: technicalEmail(authUserId), password });
      if (!error) return 'ok';
      return isAuthRetryableFetchError(error) || error.status === 429 || (error.status ?? 0) >= 500 ? 'unavailable' : 'invalid';
    },

    async deleteAccount(authUserId) {
      const { error } = await admin().auth.admin.deleteUser(authUserId);
      if (error && error.status !== 404) {
        throw new AccountError(error.code ?? 'unknown', `Ștergerea contului tehnic a eșuat (${error.code ?? error.status})`);
      }
    },

    async signOut() {
      await session.auth.signOut({ scope: 'local' });
    },
  };
}
