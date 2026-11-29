import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.invitationId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('revoke_invitation', { p_invitation: body.invitationId });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
