/**
 * Contractul furnizorului de autentificare. Restul aplicației lucrează doar cu ID-uri de profil;
 * contul tehnic din furnizor (azi Supabase Auth) este un detaliu al adaptorului.
 */
export type SignInResult = 'ok' | 'invalid' | 'unavailable';

export interface AuthProvider {
  /** ID-ul contului tehnic din sesiunea curentă, după verificarea semnăturii; null fără sesiune. */
  getSessionAuthUserId(): Promise<string | null>;
  /** Verifică parola profilului și, la succes, setează sesiunea (cookie-uri). */
  signIn(profileId: string, password: string): Promise<SignInResult>;
  /** Creează sau actualizează contul tehnic al profilului, cu parola dată. */
  ensureAccount(profileId: string, password: string, authUserId: string | null): Promise<void>;
  signOut(): Promise<void>;
}
