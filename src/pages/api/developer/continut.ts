import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import { EDITABLE_CONTENT_KEYS, MAX_CONTENT_LENGTH } from '../../../lib/ui/content';

/** Salvează un text editabil (Markdown). Doar cu `dezvoltator.continut` (verificat în `public.set_app_content`). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { key, content } = (body ?? {}) as Record<string, unknown>;
  if (typeof key !== 'string' || !EDITABLE_CONTENT_KEYS.includes(key)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof content !== 'string' || content.length > MAX_CONTENT_LENGTH) {
    return jsonResponse({ error: `Textul poate avea cel mult ${MAX_CONTENT_LENGTH} de caractere.` }, 400);
  }

  const { error } = await locals.supabase.rpc('set_app_content', { p_key: key, p_body: content });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
