import { createClient } from '@supabase/supabase-js';
import { createServerClient, parseCookieHeader } from '@supabase/ssr';
import type { AstroCookies } from 'astro';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, SUPABASE_URL } from 'astro:env/server';

interface RequestContext {
  request: Request;
  cookies: AstroCookies;
}

/** Client Supabase cu sesiunea utilizatorului (cookie-uri); RLS se aplică normal. */
export function createSupabaseServerClient(context: RequestContext, responseHeaders: Headers) {
  return createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookies: {
      getAll() {
        return parseCookieHeader(context.request.headers.get('Cookie') ?? '').map(({ name, value }) => ({
          name,
          value: value ?? '',
        }));
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value, options } of cookiesToSet) {
          context.cookies.set(name, value, { ...options, httpOnly: true, secure: true, sameSite: 'lax' });
        }
        for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, value);
      },
    },
  });
}

/**
 * Client privilegiat (ocolește RLS). Se folosește exclusiv pe server, doar pentru operații
 * care nu pot fi realizate cu sesiunea utilizatorului (ex. rezolvarea numelui la autentificare).
 */
export function createSupabaseAdminClient() {
  return createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
