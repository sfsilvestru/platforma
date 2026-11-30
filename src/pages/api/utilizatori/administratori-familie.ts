import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import { parseAccountId } from '../../../lib/users/validation';

/** Acordă sau retrage dreptul de administrare a familiei (`public.set_family_admin`, reguli în baza de date). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const accountId = parseAccountId(body.accountId);
  if (!accountId.ok) return jsonResponse({ error: accountId.error }, 400);
  if (typeof body.granted !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_family_admin', { p_account_id: accountId.value, p_granted: body.granted });
  if (error?.code === '22023') return jsonResponse({ error: 'ID-ul nu aparține unui enoriaș activ.' }, 400);
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
