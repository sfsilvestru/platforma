import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { normalizeDomain, normalizeLocalPart } from '../../../lib/mail/addresses';
import { mailRpcError } from '../../../lib/mail/endpoint';
import { sealWithLookup } from '../../../lib/personal-data/cipher';

const fail = (error: string) => jsonResponse({ error }, 400);
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length <= max ? value : null);
const account = (value: unknown) => (typeof value === 'number' || typeof value === 'string') && /^\d{6,9}$/.test(String(value)) ? Number(value) : null;

/** Configurarea corespondenței (developer): domeniu, căsuțe, membri, verificarea redirecționărilor, șabloane. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { supabase, personalData: cipher } = locals;

  switch (body.action) {
    case 'settings': {
      const domain = body.domain ? normalizeDomain(body.domain) : null;
      const relay = normalizeLocalPart(body.relay_local);
      if ((body.domain && !domain) || !relay || typeof body.inbound_enabled !== 'boolean') return fail('Domeniu sau adresă de redirecționare invalide.');
      const { error } = await supabase.rpc('mail_admin_save_settings', { p_domain: domain, p_relay_local: relay, p_inbound_enabled: body.inbound_enabled });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'create_mailbox': {
      const kind = body.kind === 'parohie' || body.kind === 'preot' ? body.kind : null;
      const local = normalizeLocalPart(body.local_part);
      const name = kind === 'parohie' ? text(body.name, 120)?.trim() : null;
      const owner = kind === 'preot' ? account(body.owner_account) : null;
      if (!kind || !local || (kind === 'parohie' && (!name || name.length < 2)) || (kind === 'preot' && !owner)) {
        return fail('Completați tipul, adresa (litere mici, cifre, „.”, „-”, „_”) și numele sau ID-ul preotului.');
      }
      if (!cipher) return personalDataUnavailableResponse();
      const sealed = await sealWithLookup(cipher, 'email', local);
      const { data, error } = await supabase.rpc('mail_admin_create_mailbox', {
        p_kind: kind,
        p_name: name,
        p_owner_account: owner,
        p_local_part: sealed.value,
        p_local_lookup: sealed.lookup,
      });
      if (error?.code === '23505') return jsonResponse({ error: 'Adresa sau căsuța personală există deja.' }, 409);
      return error ? mailRpcError(error) : jsonResponse({ id: data });
    }
    case 'update_mailbox': {
      if (!isUuid(body.mailbox)) return fail('Cerere invalidă.');
      const active = typeof body.is_active === 'boolean' ? body.is_active : null;
      const verified = typeof body.forward_verified === 'boolean' ? body.forward_verified : null;
      const { error } = await supabase.rpc('mail_admin_update_mailbox', { p_mailbox: body.mailbox, p_is_active: active, p_forward_verified: verified });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'member': {
      const id = account(body.account_id);
      if (!isUuid(body.mailbox) || !id || typeof body.member !== 'boolean') return fail('Introduceți ID-ul contului (6 cifre).');
      const { error } = await supabase.rpc('mail_admin_set_member', { p_mailbox: body.mailbox, p_account: id, p_member: body.member });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'template_save': {
      const name = text(body.name, 80)?.trim();
      const subject = text(body.subject ?? '', 300);
      const content = text(body.body ?? '', 20000);
      if (!name || name.length < 2 || subject === null || content === null || (body.id !== null && body.id !== undefined && !isUuid(body.id))) {
        return fail('Numele (2–80 de caractere), subiectul (cel mult 300) și textul (cel mult 20.000) sunt obligatorii.');
      }
      const { data, error } = await supabase.rpc('mail_admin_save_template', { p_id: body.id ?? null, p_name: name, p_subject: subject, p_body: content });
      if (error?.code === '23505') return jsonResponse({ error: 'Există deja un șablon cu acest nume.' }, 409);
      return error ? mailRpcError(error) : jsonResponse({ id: data });
    }
    case 'template_delete': {
      if (!isUuid(body.id)) return fail('Cerere invalidă.');
      const { error } = await supabase.rpc('mail_admin_delete_template', { p_id: body.id });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    default:
      return fail('Cerere invalidă.');
  }
};
