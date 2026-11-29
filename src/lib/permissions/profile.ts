export type UserRole = 'enorias' | 'preot';

export interface Profile {
  id: string;
  account_id: number;
  display_name: string;
  role: UserRole;
  is_admin: boolean;
  is_developer: boolean;
  is_active: boolean;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  enorias: 'Enoriaș',
  preot: 'Preot',
};

/**
 * Titulatura afișată: preoții pot avea titlul de administrator (ales de developer),
 * iar enoriașii primesc automat titlul de moderator când au cel puțin o funcție acordată explicit.
 */
export function profileTitle(profile: Pick<Profile, 'role' | 'is_admin'>, explicitGrants: number): string {
  const base = ROLE_LABELS[profile.role];
  if (profile.role === 'preot' && profile.is_admin) return `${base} · Administrator`;
  if (profile.role === 'enorias' && explicitGrants > 0) return `${base} · Moderator`;
  return base;
}
