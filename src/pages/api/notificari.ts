import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../lib/http';
import { parsePushSubscription } from '../../lib/push/webpush';

/** Abonarea dispozitivului curent la notificările push (abonamentul se criptează) sau dezabonarea lui. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.push) return jsonResponse({ error: 'Notificările nu sunt configurate.' }, 503);
  if (!locals.personalData) return personalDataUnavailableResponse();
  const body = (await request.json().catch(() => null)) as { actiune?: unknown; abonament?: unknown } | null;
  const subscription = parsePushSubscription(body?.abonament);
  if (!subscription || (body?.actiune !== 'abonare' && body?.actiune !== 'dezabonare')) {
    return jsonResponse({ error: 'Datele introduse nu sunt valide.' }, 400);
  }

  const lookup = await locals.personalData.lookup('push_endpoint', subscription.endpoint);
  const { error } = body.actiune === 'abonare'
    ? await locals.supabase.rpc('save_push_subscription', {
      p_lookup: lookup,
      p_subscription: await locals.personalData.seal('push_subscription', JSON.stringify(subscription)),
    })
    : await locals.supabase.rpc('delete_push_subscription', { p_lookup: lookup });
  if (error) return rpcErrorResponse(error);
  return jsonResponse({ ok: true });
};
