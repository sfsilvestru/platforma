import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseGroupMemberIdentifier, parseGroupName, parseQuota } from '../../../lib/users/validation';

const MESSAGES: Record<string, Record<string, string>> = {
  '23505': {
    'creeaza-familie': 'Faceți deja parte dintr-o familie.',
    invita: 'Persoana este deja în grup, are o invitație în așteptare sau face parte din altă familie.',
  },
  '23514': {
    'solicita-grup': 'Ați atins numărul maxim de grupuri sociale active sau în așteptare.',
    invita: 'Cota de membri a fost atinsă; cereți o cotă mai mare.',
    cota: 'Cota de membri a fost atinsă; cereți o suplimentare.',
    elimina: 'Membrii fără acces propriu nu pot fi eliminați; pentru ei se poate cere ștergerea contului.',
    administrator: 'Grupul trebuie să păstreze cel puțin un administrator.',
  },
  '22023': {
    invita: 'Nu a fost găsit un enoriaș activ cu acest identificator.',
    cota: 'Cota cerută trebuie să fie mai mare decât cea aprobată.',
    administrator: 'Nu puteți retrage administrarea ultimului administrator.',
  },
};

/** Operațiile administratorului unui grup. Regulile (drept, stare, aprobări) sunt aplicate în baza de date. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action : '';

  let result: { error: { code?: string } | null };
  switch (action) {
    case 'creeaza-familie':
    case 'solicita-grup': {
      if (!locals.personalData) return personalDataUnavailableResponse();
      const name = parseGroupName(body.name);
      if (!name.ok) return jsonResponse({ error: name.error }, 400);
      const quota = parseQuota(body.quota ?? 0, 0, 50);
      if (!quota.ok) return jsonResponse({ error: quota.error }, 400);
      result = await locals.supabase.rpc(action === 'creeaza-familie' ? 'create_family_group' : 'request_social_group', {
        p_name: await locals.personalData.seal('group_name', name.value),
        p_requested_quota: quota.value,
      });
      break;
    }
    case 'cota': {
      const quota = parseQuota(body.quota, 1, 50);
      if (!isUuid(body.groupId) || !quota.ok) return jsonResponse({ error: quota.ok ? 'Cerere invalidă.' : quota.error }, 400);
      result = await locals.supabase.rpc('request_group_quota', { p_group: body.groupId, p_quota: quota.value });
      break;
    }
    case 'invita': {
      const identifier = parseGroupMemberIdentifier(body.identifier ?? body.accountId);
      if (!isUuid(body.groupId) || !identifier.ok) return jsonResponse({ error: identifier.ok ? 'Cerere invalidă.' : identifier.error }, 400);
      if (identifier.value.kind === 'id') {
        result = await locals.supabase.rpc('invite_existing_to_group', { p_group: body.groupId, p_account_id: identifier.value.value });
      } else {
        if (!locals.personalData) return personalDataUnavailableResponse();
        result = await locals.supabase.rpc('invite_existing_to_group_by_lookup', {
          p_group: body.groupId,
          p_lookup_field: identifier.value.field,
          p_lookup: await locals.personalData.lookup(identifier.value.field, identifier.value.value),
        });
      }
      break;
    }
    case 'administrator': {
      if (!isUuid(body.groupId) || !isUuid(body.profileId) || typeof body.enabled !== 'boolean') {
        return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      }
      result = await locals.supabase.rpc('set_group_member_admin', {
        p_group: body.groupId,
        p_profile: body.profileId,
        p_admin: body.enabled,
      });
      break;
    }
    case 'elimina': {
      if (!isUuid(body.groupId) || !isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      result = await locals.supabase.rpc('remove_group_member', { p_group: body.groupId, p_profile: body.profileId });
      break;
    }
    case 'notificari': {
      if (!isUuid(body.groupId) || typeof body.enabled !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      result = await locals.supabase.rpc('set_group_forward_notifications', { p_group: body.groupId, p_enabled: body.enabled });
      break;
    }
    default:
      return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }

  if (result.error) {
    const message = MESSAGES[result.error.code ?? '']?.[action];
    if (message) return jsonResponse({ error: message }, result.error.code === '22023' ? 400 : 409);
    return rpcErrorResponse(result.error);
  }
  return jsonResponse({ ok: true });
};
