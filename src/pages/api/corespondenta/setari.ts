import type { APIRoute } from 'astro';
import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { normalizeEmail, normalizeLocalPart } from '../../../lib/mail/addresses';
import { loadServerRoutingAdapter } from '../../../lib/mail/cloudflare-routing';
import { mailRpcError } from '../../../lib/mail/endpoint';
import { reveal, sealWithLookup } from '../../../lib/personal-data/cipher';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';

/** Adresele de redirecționare ale căsuței comune a parohiei (membrii căsuței). */
export const GET: APIRoute = async ({ url, locals }) => {
  const mailbox = url.searchParams.get('mailbox');
  if (!isUuid(mailbox)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { data, error } = await locals.supabase.rpc('mail_forwards_list', { p_mailbox: mailbox });
  if (error) return mailRpcError(error);
  const forwards = await Promise.all(((data ?? []) as { forward_id: string; address: string; verified: boolean }[]).map(async (row) => ({
    id: row.forward_id,
    address: (await reveal(locals.personalData, 'email', row.address)) ?? '',
    verified: row.verified,
  })));
  return jsonResponse({ forwards });
};

/** Redirecționarea căsuței personale a preotului (o adresă privată) sau a căsuței comune (mai multe adrese). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  if (body.action === 'forward_add') {
    const address = normalizeEmail(body.address);
    if (!isUuid(body.mailbox) || !address) return jsonResponse({ error: 'Introduceți o adresă de e-mail validă.' }, 400);
    if (!locals.personalData) return personalDataUnavailableResponse();
    const sealed = await sealWithLookup(locals.personalData, 'email', address);
    const { error } = await locals.supabase.rpc('mail_add_forward', { p_mailbox: body.mailbox, p_address: sealed.value, p_lookup: sealed.lookup });
    if (error?.code === '23505') return jsonResponse({ error: 'Adresa este deja folosită (de un preot sau de o căsuță).' }, 409);
    if (error?.code === '23514') return jsonResponse({ error: 'Căsuța poate avea cel mult 10 adrese de redirecționare.' }, 400);
    return error ? mailRpcError(error) : jsonResponse({ ok: true });
  }
  if (body.action === 'forward_remove') {
    if (!isUuid(body.forward)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('mail_remove_forward', { p_forward: body.forward });
    return error ? mailRpcError(error) : jsonResponse({ ok: true });
  }
  if (body.action === 'claim_address') {
    const local = normalizeLocalPart(body.local_part);
    if (!local) return jsonResponse({ error: 'Adresa conține doar litere mici, cifre, „.”, „-”, „_” (ex. ioan.popescu).' }, 400);
    if (!locals.personalData) return personalDataUnavailableResponse();
    const { data } = await locals.supabase.rpc('mail_address_claim_info');
    const info = ((data ?? []) as { can_claim: boolean; domain: string; relay_local: string }[])[0];
    if (!info?.can_claim) return jsonResponse({ error: 'Nu vă puteți alege o adresă personală.' }, 403);
    if (local === info.relay_local) return jsonResponse({ error: 'Adresa este rezervată platformei.' }, 409);
    const sealed = await sealWithLookup(locals.personalData, 'email', local);
    const { error } = await locals.supabase.rpc('mail_claim_address', { p_local_part: sealed.value, p_local_lookup: sealed.lookup });
    if (error?.code === '23505') return jsonResponse({ error: 'Adresa este deja folosită. Alegeți alta.' }, 409);
    if (error) return mailRpcError(error);
    // Adresa nouă primește implicit din exterior: regula Cloudflare se creează cu configurația adaptorului (doar server).
    try {
      const routing = await loadServerRoutingAdapter(createSupabaseAdminClient(), APP_CONFIG_ENCRYPTION_KEY);
      await routing?.routeAddressToWorker(`${local}@${info.domain}`);
    } catch (failure) {
      console.error('Regula Cloudflare pentru adresa preotului nu a putut fi creată', { message: failure instanceof Error ? failure.message : 'necunoscut' });
    }
    return jsonResponse({ ok: true });
  }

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
  if (error?.code === '23505') return jsonResponse({ error: 'Adresa este deja folosită de alt preot sau de căsuța parohiei.' }, 409);
  return error ? mailRpcError(error) : jsonResponse({ ok: true });
};
