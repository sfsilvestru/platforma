import type { SupabaseClient } from '@supabase/supabase-js';
import type { LoginIdentifier } from './identifier';
import { LOGIN_GUARD, type AccountDirectory, type LoginGuard } from './login';

// Implementări pe baza de date (PostgreSQL prin supabase-js, cu cheia secretă). Nu depind de Supabase Auth.

function identifierValue(identifier: LoginIdentifier): string {
  switch (identifier.kind) {
    case 'account_id':
      return identifier.accountId;
    case 'email':
      return identifier.email;
    case 'phone':
      return identifier.phone;
    case 'name':
      return identifier.name;
  }
}

function check<T>(result: { data: T; error: { code?: string } | null }, operation: string): T {
  if (result.error) throw new Error(`${operation} a eșuat (${result.error.code ?? 'necunoscut'})`);
  return result.data;
}

export function createDbAccountDirectory(admin: () => SupabaseClient): AccountDirectory {
  return {
    async resolve(identifier) {
      const data = check(
        await admin().rpc('resolve_login', { p_kind: identifier.kind, p_value: identifierValue(identifier) }),
        'Rezolvarea contului',
      );
      return (data as string | null) ?? null;
    },
    async ensureEnvDeveloper(displayName) {
      const rows = check(
        await admin().rpc('ensure_env_developer', { p_display_name: displayName }),
        'Pregătirea contului developer',
      ) as { profile_id: string; auth_user_id: string | null }[];
      const row = rows[0];
      if (!row) throw new Error('Pregătirea contului developer nu a întors un profil');
      return { profileId: row.profile_id, authUserId: row.auth_user_id };
    },
  };
}

export function createDbLoginGuard(admin: () => SupabaseClient): LoginGuard {
  const toDate = (value: unknown) => (typeof value === 'string' ? new Date(value) : null);
  return {
    async status(key) {
      return toDate(check(await admin().rpc('login_guard_status', { p_key: key }), 'Verificarea blocării'));
    },
    async registerFailure(key) {
      const data = check(
        await admin().rpc('login_guard_register_failure', {
          p_key: key,
          p_max_failures: LOGIN_GUARD.maxFailures,
          p_window_seconds: LOGIN_GUARD.windowSeconds,
          p_ban_seconds: LOGIN_GUARD.banSeconds,
        }),
        'Înregistrarea eșecului',
      );
      return toDate(data);
    },
    async reset(key) {
      check(await admin().rpc('login_guard_reset', { p_key: key }), 'Resetarea blocării');
    },
  };
}
