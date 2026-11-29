import type { APIContext } from 'astro';
import { defineMiddleware } from 'astro:middleware';
import { DEVELOPER_BYPASS_LOGIN_GUARD, DEVELOPER_PASSWORD, DEVELOPER_USERNAME } from 'astro:env/server';
import { createSupabaseAdminClient, createSupabaseServerClient } from './lib/supabase/server';
import { createSupabaseAuthProvider } from './lib/auth/supabase-provider';
import { DEVELOPER_SESSION_COOKIE, verifyDeveloperSessionToken } from './lib/auth/developer-session';
import { developerFromEnv } from './lib/auth/login';
import { READ_ONLY_DEVELOPER_FUNCTIONS, readOnlyDeveloperProfile } from './lib/auth/readonly-developer';
import {
  DEVELOPER_HOME,
  HOME_AFTER_LOGIN,
  isAllowedWhenReadOnly,
  isPublicPath,
  normalizePath,
  sectionFor,
} from './lib/permissions/routes';
import type { Profile } from './lib/permissions/profile';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  // Platforma este privată: nu se indexează în niciun mediu.
  'X-Robots-Tag': 'noindex, nofollow',
};

export const onRequest = defineMiddleware(async (context, next) => {
  const pendingHeaders = new Headers();
  const supabase = createSupabaseServerClient(context, pendingHeaders);
  const auth = createSupabaseAuthProvider(supabase, createSupabaseAdminClient);
  context.locals.supabase = supabase;
  context.locals.auth = auth;
  context.locals.profile = null;
  context.locals.functions = new Set();
  context.locals.readOnly = false;

  try {
    if (await auth.getSessionAuthUserId()) {
      const [{ data: profiles }, { data: functions }] = await Promise.all([
        supabase.rpc('my_profile'),
        supabase.rpc('my_functions'),
      ]);
      const profile = (profiles as Profile[] | null)?.[0];
      if (profile?.is_active) {
        context.locals.profile = profile;
        context.locals.functions = new Set((functions as string[] | null) ?? []);
      }
    }
  } catch (error) {
    console.error('Sesiunea nu a putut fi verificată', { message: error instanceof Error ? error.message : 'necunoscut' });
  }

  if (!context.locals.profile) {
    const token = context.cookies.get(DEVELOPER_SESSION_COOKIE)?.value;
    const developer = token ? developerFromEnv(DEVELOPER_USERNAME, DEVELOPER_PASSWORD, DEVELOPER_BYPASS_LOGIN_GUARD) : null;
    if (developer && (await verifyDeveloperSessionToken(token, developer))) {
      context.locals.profile = readOnlyDeveloperProfile(developer.username);
      context.locals.functions = READ_ONLY_DEVELOPER_FUNCTIONS;
      context.locals.readOnly = true;
    }
  }

  const response = await guard(context, next);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(key, value);
  pendingHeaders.forEach((value, key) => response.headers.set(key, value));
  if (context.locals.profile) response.headers.set('Cache-Control', 'private, no-store');
  return response;
});

async function guard(context: APIContext, next: () => Promise<Response>): Promise<Response> {
  const path = normalizePath(context.url.pathname);
  const { profile, functions, readOnly } = context.locals;
  const isApi = path.startsWith('/api/');

  if (!profile) {
    if (isPublicPath(path)) return next();
    return isApi ? new Response(null, { status: 401 }) : context.redirect('/', 303);
  }

  if (readOnly && !isAllowedWhenReadOnly(context.request.method, path)) {
    return new Response(JSON.stringify({ error: 'Mod doar citire: baza de date nu este disponibilă pentru modificări.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (path === '/') return context.redirect(readOnly ? DEVELOPER_HOME : HOME_AFTER_LOGIN, 303);

  const section = sectionFor(path);
  if (section && !functions.has(section.requires)) {
    if (section.hidden || isApi) return new Response(null, { status: 404 });
    return context.rewrite('/acces-interzis');
  }

  return next();
}
