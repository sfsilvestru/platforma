/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    supabase: import('@supabase/supabase-js').SupabaseClient;
    auth: import('./lib/auth/provider').AuthProvider;
    profile: import('./lib/permissions/profile').Profile | null;
    functions: ReadonlySet<string>;
    /** Sesiune de urgență a developerului: fără bază de date, fără scrieri. */
    readOnly: boolean;
  }
}
