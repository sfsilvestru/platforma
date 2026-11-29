import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Acordă sau retrage o funcție unui utilizator. Regulile de autorizare sunt aplicate în `public.set_user_function`. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { userId, functionKey, granted } = (body ?? {}) as Record<string, unknown>;
  if (!isUuid(userId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof functionKey !== 'string' || functionKey.length > 100) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof granted !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_user_function', {
    p_user: userId,
    p_key: functionKey,
    p_granted: granted,
  });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
