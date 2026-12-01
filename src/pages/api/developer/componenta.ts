import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Afișează sau ascunde global o componentă vizuală. Doar developerul (verificat în `public.set_ui_component_visible`). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { componentKey, visible } = (body ?? {}) as Record<string, unknown>;
  if (typeof componentKey !== 'string' || componentKey.length > 100) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof visible !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_ui_component_visible', { p_key: componentKey, p_visible: visible });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
