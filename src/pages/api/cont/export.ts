import type { APIRoute } from 'astro';
import { isUuid, jsonResponse } from '../../../lib/http';
import { reveal } from '../../../lib/personal-data/cipher';

interface ExportData {
  profil: {
    id_cont: number;
    nume_vizual: string | null;
    nume_familie?: string | null;
    prenume?: string | null;
    email: string | null;
    telefon: string | null;
    duhovnic?: string | null;
  } | null;
  grupuri: { nume: string | null }[];
  abonamente?: { adresa_livrare: string | null }[];
  programari_spovedanie?: { preot: string | null }[];
  prezente_spovedanie_in_locul_altcuiva?: { preot: string | null }[];
  delegari_spovedanie?: { preot: string | null }[];
  [section: string]: unknown;
}

/** Exportul datelor personale (dreptul de acces și portabilitate), decriptate pentru persoana vizată. */
export const GET: APIRoute = async ({ url, locals }) => {
  const member = url.searchParams.get('membru');
  const target = member ?? locals.profile?.id;
  if (!isUuid(target)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { data, error } = await locals.supabase.rpc('personal_data_export', { p_profile: target });
  if (error || !data) {
    if (error?.code === '42501') return jsonResponse({ error: 'Nu aveți permisiunea pentru această acțiune.' }, 403);
    console.error('Exportul datelor a eșuat', { code: error?.code });
    return jsonResponse({ error: 'Exportul nu a putut fi generat. Încercați din nou.' }, 500);
  }

  const exported = data as ExportData;
  const cipher = locals.personalData;
  if (exported.profil) {
    exported.profil.nume_vizual = await reveal(cipher, 'display_name', exported.profil.nume_vizual);
    exported.profil.nume_familie = await reveal(cipher, 'last_name', exported.profil.nume_familie);
    exported.profil.prenume = await reveal(cipher, 'first_name', exported.profil.prenume);
    exported.profil.email = await reveal(cipher, 'email', exported.profil.email);
    exported.profil.telefon = await reveal(cipher, 'phone', exported.profil.telefon);
    exported.profil.duhovnic = await reveal(cipher, 'display_name', exported.profil.duhovnic);
  }
  for (const group of exported.grupuri ?? []) group.nume = await reveal(cipher, 'group_name', group.nume);
  for (const subscription of exported.abonamente ?? []) {
    subscription.adresa_livrare = await reveal(cipher, 'address', subscription.adresa_livrare);
  }
  for (const entry of [...(exported.programari_spovedanie ?? []), ...(exported.prezente_spovedanie_in_locul_altcuiva ?? []), ...(exported.delegari_spovedanie ?? [])]) {
    entry.preot = await reveal(cipher, 'display_name', entry.preot);
  }

  const body = JSON.stringify({ platforma: 'Parohia Sfântul Silvestru', ...exported }, null, 2);
  return new Response(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="date-personale-${exported.profil?.id_cont ?? 'cont'}.json"`,
      'Cache-Control': 'no-store',
    },
  });
};
