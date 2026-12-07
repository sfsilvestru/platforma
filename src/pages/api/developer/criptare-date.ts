import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { GROUP_NAME_TAKEN_CODE, sealWithLookup, sealedIdentityParams } from '../../../lib/personal-data/cipher';

interface LegacyRow {
  source: 'profil' | 'invitatie';
  id: string;
  account_id: number | null;
  display_name: string | null;
  email: string | null;
  phone: string | null;
}

const BATCH = 100;
const MAX_BATCHES = 50;

/** Criptează datele personale rămase în clar (rânduri create înainte de migrarea de criptare). Doar developer. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const cipher = locals.personalData;
  if (!cipher) return personalDataUnavailableResponse();

  const seen = new Set<string>();
  const conflicts: number[] = [];
  let profiles = 0;
  let invitations = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const { data, error } = await locals.supabase.rpc('personal_data_legacy_rows', { p_limit: BATCH });
    if (error) return rpcErrorResponse(error);
    const rows = ((data ?? []) as LegacyRow[]).filter((row) => !seen.has(row.id));
    if (rows.length === 0) break;

    for (const row of rows) {
      seen.add(row.id);
      const open = (field: 'display_name' | 'email' | 'phone', value: string | null) =>
        value === null ? Promise.resolve(null) : cipher.open(field, value);
      if (row.source === 'profil') {
        const identity = await sealedIdentityParams(cipher, {
          displayName: (await open('display_name', row.display_name)) ?? '',
          email: await open('email', row.email),
          phone: await open('phone', row.phone),
        });
        const { error: sealError } = await locals.supabase.rpc('seal_legacy_profile', { p_profile: row.id, ...identity });
        if (sealError?.code === '23505') conflicts.push(row.account_id ?? 0);
        else if (sealError) return rpcErrorResponse(sealError);
        else profiles += 1;
      } else {
        const email = await sealWithLookup(cipher, 'email', await open('email', row.email));
        const { error: sealError } = await locals.supabase.rpc('seal_legacy_invitation', {
          p_invitation: row.id,
          p_email: email.value,
          p_email_lookup: email.lookup,
        });
        if (sealError) return rpcErrorResponse(sealError);
        invitations += 1;
      }
    }
  }

  let groups = 0;
  const groupConflicts: string[] = [];
  const { data: groupRows, error: groupsError } = await locals.supabase.rpc('developer_groups_missing_name_lookup', { p_limit: 500 });
  if (groupsError) return rpcErrorResponse(groupsError);
  for (const group of (groupRows ?? []) as { group_id: string; name: string }[]) {
    const name = await cipher.open('group_name', group.name);
    const { error: lookupError } = await locals.supabase.rpc('developer_set_group_name_lookup', {
      p_group: group.group_id,
      p_name_lookup: await cipher.lookup('group_name', name),
    });
    if (lookupError?.code === GROUP_NAME_TAKEN_CODE) groupConflicts.push(name);
    else if (lookupError) return rpcErrorResponse(lookupError);
    else groups += 1;
  }

  return jsonResponse({ ok: true, profiles, invitations, conflicts, groups, groupConflicts });
};
