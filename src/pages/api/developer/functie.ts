import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Activează sau dezactivează global o funcție. Doar developerul (verificat în `public.set_function_enabled`). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { functionKey, enabled } = (body ?? {}) as Record<string, unknown>;
  if (typeof functionKey !== 'string' || functionKey.length > 100) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof enabled !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_function_enabled', { p_key: functionKey, p_enabled: enabled });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
