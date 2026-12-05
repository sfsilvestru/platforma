import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseAccountId, parseGroupName, parseQuota } from '../../../lib/users/validation';

const MESSAGES: Record<string, Record<string, string>> = {
  '23505': {
    'creeaza-familie': 'Faceți deja parte dintr-o familie.',
    invita: 'Persoana este deja în grup, are o invitație în așteptare sau face parte din altă familie.',
  },
  '23514': {
    'solicita-grup': 'Ați atins numărul maxim de grupuri sociale active sau în așteptare.',
    elimina: 'Membrii fără acces propriu nu pot fi eliminați; pentru ei se poate cere ștergerea contului.',
  },
  '22023': {
    invita: 'ID-ul nu aparține unui enoriaș activ.',
    cota: 'Cota cerută trebuie să fie mai mare decât cea aprobată.',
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
      const quota = parseQuota(body.quota ?? 0, 0, 20);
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
      const accountId = parseAccountId(body.accountId);
      if (!isUuid(body.groupId) || !accountId.ok) return jsonResponse({ error: accountId.ok ? 'Cerere invalidă.' : accountId.error }, 400);
      result = await locals.supabase.rpc('invite_existing_to_group', { p_group: body.groupId, p_account_id: accountId.value });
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
