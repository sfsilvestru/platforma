import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

const ROLES = new Set(['enorias', 'preot']);

/** Schimbă rolul de bază și titlul de administrator. Doar developerul (verificat în `public.set_user_access`). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { userId, role, isAdmin } = (body ?? {}) as Record<string, unknown>;
  if (!isUuid(userId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof role !== 'string' || !ROLES.has(role)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof isAdmin !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_user_access', {
    p_user: userId,
    p_role: role,
    p_is_admin: isAdmin,
  });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
