import type { Profile } from '../permissions/profile';
import { APP_FUNCTIONS } from '../permissions/catalog';

/** Profil sintetic pentru sesiunea de urgență: nu există în baza de date și nu poate scrie nimic. */
export function readOnlyDeveloperProfile(username: string): Profile {
  return {
    id: 'developer-urgenta',
    account_id: 0,
    display_name: username,
    role: 'enorias',
    is_admin: false,
    is_developer: true,
    is_active: true,
  };
}

export const READ_ONLY_DEVELOPER_FUNCTIONS: ReadonlySet<string> = new Set(APP_FUNCTIONS.map((f) => f.key));
