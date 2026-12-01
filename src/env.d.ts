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
  }
}
