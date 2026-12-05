import type { APIRoute } from 'astro';
import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { normalizeDomain, normalizeEmail, normalizeLocalPart } from '../../../lib/mail/addresses';
import { loadRoutingAdapter, MailRoutingError } from '../../../lib/mail/cloudflare-routing';
import { mailRpcError } from '../../../lib/mail/endpoint';
import { isMailStorageKey } from '../../../lib/mail/runtime';
import { sealWithLookup, type PersonalDataCipher } from '../../../lib/personal-data/cipher';

const fail = (error: string) => jsonResponse({ error }, 400);
const text = (value: unknown, max: number) => (typeof value === 'string' && value.length <= max ? value : null);
const account = (value: unknown) => (typeof value === 'number' || typeof value === 'string') && /^\d{6,9}$/.test(String(value)) ? Number(value) : null;
const DEFAULT_PARISH_NAME = 'Parohia Sfântul Silvestru';
const RELAY_CONFLICT = 'Adresa platformei (redirecționare) trebuie să fie diferită de adresele căsuțelor.';

/** Părțile locale ale căsuțelor existente, decriptate (pentru a evita suprapunerea cu adresa platformei). */
async function mailboxLocals(supabase: SupabaseClient, cipher: PersonalDataCipher): Promise<string[]> {
  return (await domainAddresses(supabase, cipher)).locals;
}

async function currentRelay(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase.rpc('mail_admin_settings');
  return ((data ?? []) as { relay_local: string }[])[0]?.relay_local ?? null;
}

interface DomainAddress {
  mailbox: string | null;
  address: string;
  /** Primește din exterior (căsuță activă și primire pornită). */
  receive: boolean;
}

/** Adresele domeniului: căsuțele parohiei și ale preoților și adresa platformei. */
async function domainAddresses(supabase: SupabaseClient, cipher: PersonalDataCipher) {
  const [settingsResult, boxesResult] = await Promise.all([supabase.rpc('mail_admin_settings'), supabase.rpc('mail_admin_mailboxes')]);
  if (settingsResult.error || boxesResult.error) throw new Error('Setările corespondenței nu au putut fi citite.');
  const settings = ((settingsResult.data ?? []) as { domain: string | null; relay_local: string; relay_receive: boolean }[])[0];
  const boxes = (boxesResult.data ?? []) as { mailbox_id: string; local_part: string; is_active: boolean; receive_external: boolean }[];
  const locals = await Promise.all(boxes.map((row) => cipher.open('email', row.local_part)));
  const domain = settings?.domain ?? null;
  const list: DomainAddress[] = domain && settings ? [
    ...boxes.map((row, index) => ({ mailbox: row.mailbox_id, address: `${locals[index]}@${domain}`, receive: row.is_active && row.receive_external })),
    { mailbox: null, address: `${settings.relay_local}@${domain}`, receive: settings.relay_receive },
  ] : [];
  return { domain, list, locals };
}

const receiving = (list: readonly DomainAddress[]) => new Set(list.filter((item) => item.receive).map((item) => item.address));

/** Creează sau șterge regulile Cloudflare (adresă → Worker); întoarce un avertisment dacă nu s-a putut. */
async function updateRules(supabase: SupabaseClient, remove: readonly string[], add: readonly string[]): Promise<string | null> {
  if (!remove.length && !add.length) return null;
  try {
    const routing = await loadRoutingAdapter(supabase, APP_CONFIG_ENCRYPTION_KEY);
    if (!routing) return null;
    const rules = await routing.listAddressRules();
    for (const address of remove) if (!add.includes(address)) await routing.removeAddressRules(address, rules);
    for (const address of add) await routing.routeAddressToWorker(address, rules);
    return null;
  } catch (error) {
    const detail = error instanceof MailRoutingError ? ` (${error.message})` : '';
    return `Modificarea a fost salvată în platformă, dar regulile Cloudflare nu au putut fi actualizate${detail}. Folosiți „Sincronizează regulile cu Cloudflare”.`;
  }
}

/** Execută modificarea și aliniază regulile Cloudflare la adresele care primesc înainte și după. */
async function withRouting(
  supabase: SupabaseClient,
  cipher: PersonalDataCipher,
  mutate: () => Promise<Response | null>,
): Promise<Response> {
  const before = receiving((await domainAddresses(supabase, cipher)).list);
  const failed = await mutate();
  if (failed) return failed;
  const after = receiving((await domainAddresses(supabase, cipher)).list);
  const warning = await updateRules(supabase, [...before].filter((item) => !after.has(item)), [...after].filter((item) => !before.has(item)));
  return jsonResponse({ ok: true, warning });
}

/** Toate adresele din registrul de redirecționare (ale preoților și ale căsuțelor comune), decriptate. */
async function forwardAddresses(supabase: SupabaseClient, cipher: PersonalDataCipher): Promise<string[]> {
  const { data, error } = await supabase.rpc('mail_admin_forward_registry');
  if (error) throw new MailRoutingError('Adresele de redirecționare nu au putut fi citite.');
  const sealed = ((data ?? []) as { address: string }[]).map((row) => row.address);
  return [...new Set(await Promise.all(sealed.map((value) => cipher.open('email', value))))];
}

/** Configurarea corespondenței (developer): domeniu, adaptoare, căsuțe, membri, redirecționări, rutare, șabloane. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { supabase, personalData: cipher } = locals;

  switch (body.action) {
    case 'settings': {
      const domain = body.domain ? normalizeDomain(body.domain) : null;
      const relay = normalizeLocalPart(body.relay_local);
      const parishLocal = body.parish_local ? normalizeLocalPart(body.parish_local) : null;
      const parishBox = body.parish_mailbox ?? null;
      if ((body.domain && !domain) || !relay || typeof body.inbound_enabled !== 'boolean'
        || (body.parish_local && !parishLocal) || (parishBox !== null && !isUuid(parishBox))) {
        return fail('Domeniu sau adrese invalide (litere mici, cifre, „.”, „-”, „_”).');
      }
      if (!cipher) return personalDataUnavailableResponse();
      const boxes = await mailboxLocals(supabase, cipher).catch(() => null);
      if (!boxes) return fail('Căsuțele nu au putut fi citite.');
      if (relay === parishLocal || boxes.includes(relay)) return fail(RELAY_CONFLICT);
      return withRouting(supabase, cipher, async () => {
        const { error } = await supabase.rpc('mail_admin_save_settings', { p_domain: domain, p_relay_local: relay, p_inbound_enabled: body.inbound_enabled });
        if (error) return mailRpcError(error);
        if (!parishLocal) return null;
        const sealed = await sealWithLookup(cipher, 'email', parishLocal);
        const { error: addressError } = parishBox
          ? await supabase.rpc('mail_admin_set_address', { p_mailbox: parishBox, p_local_part: sealed.value, p_local_lookup: sealed.lookup })
          : await supabase.rpc('mail_admin_create_mailbox', {
            p_kind: 'parohie', p_name: DEFAULT_PARISH_NAME, p_owner_account: null, p_local_part: sealed.value, p_local_lookup: sealed.lookup,
          });
        if (addressError?.code === '23505') return jsonResponse({ error: 'Adresa parohiei este deja folosită de altă căsuță.' }, 409);
        return addressError ? mailRpcError(addressError) : null;
      });
    }
    case 'set_address': {
      const local = normalizeLocalPart(body.local_part);
      if (!isUuid(body.mailbox) || !local) return fail('Adresa conține doar litere mici, cifre, „.”, „-”, „_”.');
      if (!cipher) return personalDataUnavailableResponse();
      if (local === await currentRelay(supabase)) return fail(RELAY_CONFLICT);
      const sealed = await sealWithLookup(cipher, 'email', local);
      return withRouting(supabase, cipher, async () => {
        const { error } = await supabase.rpc('mail_admin_set_address', { p_mailbox: body.mailbox, p_local_part: sealed.value, p_local_lookup: sealed.lookup });
        if (error?.code === '23505') return jsonResponse({ error: 'Adresa este deja folosită de altă căsuță.' }, 409);
        return error ? mailRpcError(error) : null;
      });
    }
    case 'receive': {
      const mailbox = body.mailbox ?? null;
      if ((mailbox !== null && !isUuid(mailbox)) || typeof body.enabled !== 'boolean') return fail('Cerere invalidă.');
      if (!cipher) return personalDataUnavailableResponse();
      const { error } = await supabase.rpc('mail_admin_set_receive', { p_mailbox: mailbox, p_enabled: body.enabled });
      if (error) return mailRpcError(error);
      const item = (await domainAddresses(supabase, cipher)).list.find((entry) => entry.mailbox === mailbox);
      if (!item) return jsonResponse({ ok: true, warning: null });
      const warning = item.receive ? await updateRules(supabase, [], [item.address]) : await updateRules(supabase, [item.address], []);
      return jsonResponse({ ok: true, warning });
    }
    case 'forward_state': {
      const mailbox = body.mailbox ?? null;
      const forward = body.forward ?? null;
      if ((mailbox !== null && !isUuid(mailbox)) || (forward !== null && !isUuid(forward)) || (!mailbox && !forward)
        || typeof body.active !== 'boolean') {
        return fail('Cerere invalidă.');
      }
      const { error } = await supabase.rpc('mail_admin_set_forward_state', { p_mailbox: mailbox, p_forward: forward, p_active: body.active });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'adapters': {
      const mode = body.forward_mode === undefined ? null : body.forward_mode === 'platforma' || body.forward_mode === 'direct' ? body.forward_mode : undefined;
      const primary = body.storage_primary === null || body.storage_primary === undefined
        ? null
        : typeof body.storage_primary === 'string' && isMailStorageKey(body.storage_primary) ? body.storage_primary : undefined;
      if (mode === undefined || primary === undefined || (mode === null && primary === null)) return fail('Cerere invalidă.');
      const { error } = await supabase.rpc('mail_admin_save_adapters', { p_forward_mode: mode, p_storage_primary: primary });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'forward_add': {
      const address = normalizeEmail(body.address);
      if (!isUuid(body.mailbox) || !address) return fail('Introduceți o adresă de e-mail validă.');
      if (!cipher) return personalDataUnavailableResponse();
      const sealed = await sealWithLookup(cipher, 'email', address);
      const { data, error } = await supabase.rpc('mail_add_forward', { p_mailbox: body.mailbox, p_address: sealed.value, p_lookup: sealed.lookup });
      if (error?.code === '23505') return jsonResponse({ error: 'Adresa este deja folosită (de un preot sau de o căsuță).' }, 409);
      if (error?.code === '23514') return jsonResponse({ error: 'O căsuță comună poate avea cel mult 10 adrese de redirecționare.' }, 400);
      if (error) return mailRpcError(error);
      // Adresa înregistrată de developer este activă imediat (inclusiv dacă fusese dezactivată anterior).
      const { error: stateError } = await supabase.rpc('mail_admin_set_forward_state', { p_mailbox: null, p_forward: data, p_active: true });
      return stateError ? mailRpcError(stateError) : jsonResponse({ ok: true });
    }
    case 'forward_remove': {
      if (!isUuid(body.forward)) return fail('Cerere invalidă.');
      const { error } = await supabase.rpc('mail_remove_forward', { p_forward: body.forward });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'forward_verify': {
      if (!isUuid(body.forward) || typeof body.verified !== 'boolean') return fail('Cerere invalidă.');
      const { error } = await supabase.rpc('mail_admin_verify_forward', { p_forward: body.forward, p_verified: body.verified });
      return error ? mailRpcError(error) : jsonResponse({ ok: true });
    }
    case 'dns_route':
    case 'dns_catchall_off':
    case 'dns_rules_sync':
    case 'dns_register':
    case 'dns_status':
    case 'dns_sync': {
      try {
        const routing = await loadRoutingAdapter(supabase, APP_CONFIG_ENCRYPTION_KEY);
        if (!routing) return fail('Activați și configurați mai întâi adaptorul Cloudflare (DNS și Email Routing).');
        if (body.action === 'dns_route') {
          await routing.routeAllToWorker();
          return jsonResponse({ message: 'Regula catch-all trimite acum toate adresele domeniului către Worker (adresele oprite sunt respinse de platformă).' });
        }
        if (body.action === 'dns_catchall_off') {
          await routing.disableCatchAll();
          return jsonResponse({ message: 'Regula catch-all este oprită: primesc doar adresele cu regulă proprie.' });
        }
        if (!cipher) return personalDataUnavailableResponse();
        if (body.action === 'dns_rules_sync') {
          const { domain, list } = await domainAddresses(supabase, cipher);
          if (!domain) return fail('Salvați mai întâi domeniul adreselor.');
          const rules = await routing.listAddressRules();
          const wanted = receiving(list);
          let created = 0;
          let removed = 0;
          for (const address of wanted) {
            const rule = rules.find((item) => item.address === address);
            if (rule?.enabled && rule.worker === routing.workerName) continue;
            await routing.routeAddressToWorker(address, rules);
            created++;
          }
          // Regulile platformei pentru adrese oprite sau care nu mai există (ex. după schimbarea unei adrese).
          const stale = new Set(rules
            .filter((rule) => !wanted.has(rule.address) && rule.address.endsWith(`@${domain}`) && rule.worker === routing.workerName)
            .map((rule) => rule.address));
          for (const address of stale) removed += await routing.removeAddressRules(address, rules);
          return jsonResponse({ message: `Reguli create sau actualizate: ${created}; reguli șterse: ${removed}.` });
        }
        if (body.action === 'dns_status') {
          const { list } = await domainAddresses(supabase, cipher);
          const [rules, catchAll, destinations] = await Promise.all([
            routing.listAddressRules().catch(() => null),
            routing.status().catch(() => null),
            routing.listDestinations().catch(() => null),
          ]);
          const addresses = list.map((item) => {
            const rule = rules?.find((entry) => entry.address === item.address);
            const state = !rules ? 'eroare' : !rule ? 'lipsa' : !rule.enabled ? 'oprita' : rule.worker === routing.workerName ? 'worker' : 'alta';
            return { address: item.address, state };
          });
          const known = new Map((destinations ?? []).map((item) => [item.email, item.verified]));
          const statuses = (await forwardAddresses(supabase, cipher)).map((address) => ({
            email: address,
            state: !destinations ? 'eroare' : !known.has(address) ? 'neinregistrata' : known.get(address) ? 'confirmata' : 'in_asteptare',
          }));
          const catchAllWorker = Boolean(catchAll?.catchAllEnabled && catchAll.catchAllWorker === routing.workerName);
          return jsonResponse({ statuses, addresses, catchAll: catchAll ? (catchAllWorker ? 'worker' : catchAll.catchAllEnabled ? 'alta' : 'oprita') : 'eroare' });
        }
        const destinations = await routing.listDestinations();
        if (body.action === 'dns_register') {
          const known = new Set(destinations.map((item) => item.email));
          const missing = (await forwardAddresses(supabase, cipher)).filter((address) => !known.has(address));
          for (const address of missing) await routing.addDestination(address);
          return jsonResponse({ message: missing.length
            ? `${missing.length} adrese au fost înregistrate; titularii primesc un e-mail de verificare de la Cloudflare.`
            : 'Toate adresele de redirecționare sunt deja înregistrate în Cloudflare.' });
        }
        const lookups = await Promise.all(destinations.filter((item) => item.verified).map((item) => cipher.lookup('email', item.email)));
        const { data, error } = await supabase.rpc('mail_admin_mark_verified', { p_lookups: lookups });
        if (error) return mailRpcError(error);
        return jsonResponse({ message: `${Number(data ?? 0)} adrese au fost marcate ca verificate.` });
      } catch (error) {
        if (error instanceof MailRoutingError) return jsonResponse({ error: error.message }, 502);
        console.error('Operația de rutare a eșuat', { message: error instanceof Error ? error.message : 'necunoscut' });
        return jsonResponse({ error: 'Operația nu a putut fi efectuată. Verificați configurarea adaptorului și cheia master.' }, 502);
      }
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
      if (local === await currentRelay(supabase)) return fail(RELAY_CONFLICT);
      const sealed = await sealWithLookup(cipher, 'email', local);
      return withRouting(supabase, cipher, async () => {
        const { error } = await supabase.rpc('mail_admin_create_mailbox', {
          p_kind: kind,
          p_name: name,
          p_owner_account: owner,
          p_local_part: sealed.value,
          p_local_lookup: sealed.lookup,
        });
        if (error?.code === '23505') return jsonResponse({ error: 'Adresa sau căsuța personală există deja.' }, 409);
        return error ? mailRpcError(error) : null;
      });
    }
    case 'update_mailbox': {
      if (!isUuid(body.mailbox)) return fail('Cerere invalidă.');
      if (!cipher) return personalDataUnavailableResponse();
      const active = typeof body.is_active === 'boolean' ? body.is_active : null;
      const verified = typeof body.forward_verified === 'boolean' ? body.forward_verified : null;
      return withRouting(supabase, cipher, async () => {
        const { error } = await supabase.rpc('mail_admin_update_mailbox', { p_mailbox: body.mailbox, p_is_active: active, p_forward_verified: verified });
        return error ? mailRpcError(error) : null;
      });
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
