import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { confessionTopic, issueRealtimeToken } from '../../../lib/realtime/token';

const PRIEST_RE = /^[a-z0-9_]+$/;

/** Token Realtime de 10 minute pentru canalul programului unui preot pe care utilizatorul îl poate vedea. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.realtime || locals.readOnly) return jsonResponse({ error: 'Actualizările live nu sunt configurate.' }, 503);
  const body = (await request.json().catch(() => null)) as { preot?: unknown } | null;
  const priest = typeof body?.preot === 'string' ? body.preot : '';
  if (!PRIEST_RE.test(priest)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { data, error } = await locals.supabase.rpc('confession_priest_options');
  if (error) return jsonResponse({ error: 'Operația nu a putut fi efectuată. Încercați din nou.' }, 500);
  if (!((data ?? []) as { priest_key: string }[]).some((option) => option.priest_key === priest)) {
    return jsonResponse({ error: 'Programul nu este disponibil.' }, 404);
  }
  const topic = confessionTopic(priest);
  const { token, expiresAt } = await issueRealtimeToken(locals.realtime.signer, [topic]);
  return jsonResponse({ token, expiresAt, canal: topic });
};
