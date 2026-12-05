import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { createSupabaseAdminClient } from '../supabase/server';
import { loadMailStore } from './runtime';
import type { MailObjectStore } from './storage';

/** Stocarea corespondenței pentru cererile web (paginile și endpointurile Astro). */
export function loadRequestMailStore(): Promise<MailObjectStore | null> {
  return loadMailStore(createSupabaseAdminClient, APP_CONFIG_ENCRYPTION_KEY);
}
