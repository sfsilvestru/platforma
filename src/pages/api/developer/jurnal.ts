import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Șterge numai înregistrările selectate din jurnalul utilizatorilor; RPC-ul verifică developerul. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 500
    || !body.ids.every((id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
    return jsonResponse({ error: 'Selectați între 1 și 500 de înregistrări valide.' }, 400);
  }
  const { data, error } = await locals.supabase.rpc('developer_user_admin_log_delete', { p_ids: body.ids });
  if (error) return rpcErrorResponse(error);
  return jsonResponse({ ok: true, deleted: Number(data ?? 0) });
};
