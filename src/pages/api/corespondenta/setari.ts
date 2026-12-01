import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { normalizeEmail } from '../../../lib/mail/addresses';
import { mailRpcError } from '../../../lib/mail/endpoint';
import { sealWithLookup } from '../../../lib/personal-data/cipher';

/** Redirecționarea căsuței personale a preotului către o adresă privată (ex. Gmail). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.mailbox) || typeof body.forward_enabled !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const raw = typeof body.forward_address === 'string' ? body.forward_address.trim() : '';
  const address = raw ? normalizeEmail(raw) : null;
  if (raw && !address) return jsonResponse({ error: 'Adresa de e-mail nu este validă.' }, 400);
  if (body.forward_enabled && !address) return jsonResponse({ error: 'Completați adresa către care se redirecționează.' }, 400);
  if (!locals.personalData) return personalDataUnavailableResponse();

  const sealed = await sealWithLookup(locals.personalData, 'email', address);
  const { error } = await locals.supabase.rpc('mail_set_forwarding', {
    p_mailbox: body.mailbox,
    p_enabled: body.forward_enabled,
    p_address: sealed.value,
    p_lookup: sealed.lookup,
  });
  return error ? mailRpcError(error) : jsonResponse({ ok: true });
};
