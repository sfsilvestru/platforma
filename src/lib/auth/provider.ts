/**
 * Contractul furnizorului de autentificare. Restul aplicației lucrează doar cu ID-uri de profil;
 * contul tehnic din furnizor (azi Supabase Auth) este un detaliu al adaptorului.
 */
export type SignInResult = 'ok' | 'invalid' | 'unavailable';
export type PasswordChangeResult = 'ok' | 'invalid' | 'unavailable';

/** Eșec la crearea/actualizarea contului tehnic; `code` vine de la furnizor (ex. `weak_password`). */
export class AccountError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AccountError';
  }
}

export interface AuthProvider {
  /** ID-ul contului tehnic din sesiunea curentă, după verificarea semnăturii; null fără sesiune. */
  getSessionAuthUserId(): Promise<string | null>;
  /** Verifică parola profilului și, la succes, setează sesiunea (cookie-uri). */
  signIn(profileId: string, password: string): Promise<SignInResult>;
  /** Creează sau actualizează contul tehnic al profilului, cu parola dată. */
  ensureAccount(profileId: string, password: string, authUserId: string | null): Promise<void>;
  /** Revalidează parola curentă și schimbă parola contului autentificat prin sesiunea utilizatorului. */
  changePassword(currentPassword: string, newPassword: string): Promise<PasswordChangeResult>;
  /** Revalidează parola contului autentificat prin sesiune (confirmarea operațiilor sensibile). */
  verifyPassword(password: string): Promise<SignInResult>;
  /** Șterge contul tehnic al unui profil deja șters (dreptul la ștergere); nu are efect dacă nu mai există. */
  deleteAccount(authUserId: string): Promise<void>;
  signOut(): Promise<void>;
}
