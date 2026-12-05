/// <reference types="astro/client" />

declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
}

declare module 'cloudflare:email' {
  export class EmailMessage {
    constructor(from: string, to: string, raw: ReadableStream | string);
  }
}

declare namespace App {
  interface Locals {
    supabase: import('@supabase/supabase-js').SupabaseClient;
    auth: import('./lib/auth/provider').AuthProvider;
    /** Trimiterea e-mailurilor platformei, independent de furnizor (azi Brevo). */
    email: import('./lib/email/service').EmailService;
    profile: import('./lib/permissions/profile').Profile | null;
    /** Criptarea datelor personale; null dacă `PERSONAL_DATA_ENCRYPTION_KEY` lipsește. */
    personalData: import('./lib/personal-data/cipher').PersonalDataCipher | null;
    functions: ReadonlySet<string>;
    /** Sesiune de urgență a developerului: fără bază de date, fără scrieri. */
    readOnly: boolean;
    /** Notificări push; null dacă cheile VAPID sau `PERSONAL_DATA_ENCRYPTION_KEY` lipsesc. */
    push: import('./lib/push/service').PushService | null;
    /** Blocarea aplicației; null dacă `APP_LOCK_KEY` lipsește. */
    appLock: import('./lib/auth/app-lock').AppLock | null;
    /** Modul de blocare al dispozitivului pentru profilul curent (`nesetat` = neales încă). */
    appLockMode: import('./lib/auth/app-lock').LockMode | 'nesetat' | null;
    /** Actualizări live (Supabase Realtime, tokenuri emise de Worker); null dacă `REALTIME_JWT_KEY` lipsește. */
    realtime: import('./lib/realtime/token').RealtimeConfig | null;
  }
}
