import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { deliverPushQuietly } from '../../../lib/push/service';
import { revealRows } from '../../../lib/personal-data/cipher';

interface RequestRow {
  id: string;
  display_name: string | null;
  last_name: string | null;
  first_name: string | null;
  account_id: number;
  message: string | null;
  created_at: string;
  seen_at: string | null;
  resolved_at: string | null;
}

const PRIEST_RE = /^[a-z0-9_]+$/;
const MAX_REQUEST_LENGTH = 300;
// Valoarea criptată trebuie să încapă în limita din DB (public.is_sealed_value: 1024 de caractere).
const MAX_REQUEST_BYTES = 600;

/** Solicitările enoriașilor către preot (trimitere) și rezolvarea lor de către gestionar; regulile sunt în DB. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.actiune;

  if (action === 'trimite') {
    const priest = typeof body?.preot === 'string' ? body.preot : '';
    const message = typeof body?.mesaj === 'string' ? body.mesaj.replace(/\r\n?/g, '\n').trim() : '';
    if (!PRIEST_RE.test(priest) || message.length < 5 || message.length > MAX_REQUEST_LENGTH
      || new TextEncoder().encode(message).length > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: `Mesajul trebuie să aibă între 5 și ${MAX_REQUEST_LENGTH} de caractere.` }, 400);
    }
    if (!locals.personalData) return personalDataUnavailableResponse();
    const { error } = await locals.supabase.rpc('send_confession_request', {
      p_priest_key: priest,
      p_message: await locals.personalData.seal('confession_request', message),
    });
    if (error?.code === '54000') {
      return jsonResponse({ error: 'Ați trimis deja o solicitare recent sau aveți 3 solicitări nerezolvate. Încercați mai târziu.' }, 429);
    }
    if (error) return rpcErrorResponse(error);
    await deliverPushQuietly(locals);
    return jsonResponse({ ok: true });
  }

  if (action === 'lista') {
    const priest = typeof body?.preot === 'string' ? body.preot : '';
    if (!PRIEST_RE.test(priest)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { data, error } = await locals.supabase.rpc('open_confession_requests', { p_priest_key: priest });
    if (error) return rpcErrorResponse(error);
    let rows = (data ?? []) as RequestRow[];
    rows = await revealRows(locals.personalData, rows, 'display_name', 'display_name');
    rows = await revealRows(locals.personalData, rows, 'last_name', 'last_name');
    rows = await revealRows(locals.personalData, rows, 'first_name', 'first_name');
    rows = await revealRows(locals.personalData, rows, 'message', 'confession_request');
    return jsonResponse({
      solicitari: rows.map((row) => {
        const fullName = [row.last_name, row.first_name].filter(Boolean).join(' ');
        const visible = row.display_name ?? `ID ${row.account_id}`;
        return {
          id: row.id,
          label: fullName && fullName !== visible ? `${visible} (${fullName})` : visible,
          accountId: row.account_id,
          message: row.message ?? '',
          createdAt: row.created_at,
          seen: Boolean(row.seen_at),
          resolved: Boolean(row.resolved_at),
        };
      }),
    });
  }

  if (action === 'rezolva') {
    const id = body?.cerere;
    if (!isUuid(id) || typeof body?.rezolvat !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('resolve_confession_request', { p_request: id, p_resolved: body.rezolvat });
    if (error) return rpcErrorResponse(error);
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
};
