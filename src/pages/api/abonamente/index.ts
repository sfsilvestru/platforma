import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import { deliveryParams } from '../../../lib/subscriptions/params';

/** Operațiile enoriașului: cererea de abonare, retragerea cererii și modificarea livrării. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  if (body.action === 'cere') {
    if (!isUuid(body.serviceId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const details = await deliveryParams(body, locals.personalData);
    if (!details.ok) return details.response;
    const { error } = await locals.supabase.rpc('request_subscription', { p_service: body.serviceId, ...details.params });
    if (error?.code === '23505') return jsonResponse({ error: 'Aveți deja o cerere sau un abonament activ la acest serviciu.' }, 409);
    if (error?.code === '22023') return jsonResponse({ error: 'Serviciul nu mai acceptă abonări sau livrarea aleasă nu este disponibilă.' }, 400);
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  if (body.action === 'retrage') {
    const { error } = await locals.supabase.rpc('delete_subscription_request', { p_subscription: body.subscriptionId });
    if (error?.code === '22023') return jsonResponse({ error: 'Cererea a fost deja confirmată.' }, 409);
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action === 'livrare') {
    const details = await deliveryParams(body, locals.personalData);
    if (!details.ok) return details.response;
    const { error } = await locals.supabase.rpc('update_subscription_details', { p_subscription: body.subscriptionId, ...details.params });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
};
