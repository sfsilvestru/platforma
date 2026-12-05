/**
 * Adaptorul de DNS / Email Routing pentru Cloudflare (opțional): starea rutării pentru domeniu, regula „catch-all”
 * către Worker și adresele de destinație verificate, necesare doar redirecționării directe (`message.forward`).
 * Folosește API-ul Cloudflare cu un token limitat la Email Routing; nu modifică înregistrările DNS.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptIntegrationConfig, loadIntegrationConfig } from '../integrations/config';

export interface CloudflareRoutingConfig {
  apiToken: string;
  accountId: string;
  zoneId: string;
  workerName: string | null;
}

export interface MailRoutingStatus {
  enabled: boolean;
  status: string;
  catchAllEnabled: boolean;
  catchAllWorker: string | null;
}

export interface MailDestination {
  email: string;
  verified: boolean;
}

/** Regulă Email Routing pentru o singură adresă (`literal` pe câmpul `to`). */
export interface MailAddressRule {
  id: string;
  address: string;
  enabled: boolean;
  /** Workerul către care trimite regula; `null` pentru alte acțiuni (redirecționare, respingere). */
  worker: string | null;
}

/** Contractul adaptorului de rutare; pentru alt furnizor de DNS / e-mail se adaugă un adaptor nou. */
export interface MailRoutingAdapter {
  readonly name: string;
  readonly workerName: string | null;
  status(): Promise<MailRoutingStatus>;
  routeAllToWorker(): Promise<void>;
  disableCatchAll(): Promise<void>;
  listAddressRules(): Promise<MailAddressRule[]>;
  /** Creează sau actualizează regula adresei către Worker. */
  routeAddressToWorker(address: string, rules?: readonly MailAddressRule[]): Promise<void>;
  /** Șterge regulile adresei; întoarce numărul de reguli șterse. */
  removeAddressRules(address: string, rules?: readonly MailAddressRule[]): Promise<number>;
  listDestinations(): Promise<MailDestination[]>;
  addDestination(email: string): Promise<void>;
}

export class MailRoutingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailRoutingError';
  }
}

const API = 'https://api.cloudflare.com/client/v4';
const TIMEOUT_MS = 15_000;

export function cloudflareRoutingFromValues(values: Record<string, string> | null): CloudflareRoutingConfig | null {
  if (!values?.apiToken || !values.accountId || !values.zoneId) return null;
  return { apiToken: values.apiToken, accountId: values.accountId, zoneId: values.zoneId, workerName: values.workerName?.trim() || null };
}

/** Adaptorul de rutare activ (consola developer), cu setările decriptate; `null` dacă este oprit sau neconfigurat. */
export async function loadRoutingAdapter(supabase: SupabaseClient, encryptionKey: string | undefined): Promise<MailRoutingAdapter | null> {
  const { data } = await supabase.rpc('developer_integration_configs');
  const status = ((data ?? []) as { key: string; enabled: boolean }[]).find((row) => row.key === 'mail_dns.cloudflare');
  if (!status?.enabled) return null;
  const config = cloudflareRoutingFromValues(await loadIntegrationConfig(supabase, 'mail_dns.cloudflare', encryptionKey));
  return config ? createCloudflareRouting(config) : null;
}

/** Adaptorul de rutare activ, citit de server fără sesiunea developerului (doar cu clientul cu cheia secretă). */
export async function loadServerRoutingAdapter(admin: SupabaseClient, encryptionKey: string | undefined): Promise<MailRoutingAdapter | null> {
  if (!encryptionKey) return null;
  const { data, error } = await admin.rpc('mail_routing_integration');
  if (error || typeof data !== 'string' || !data) return null;
  const config = cloudflareRoutingFromValues(await decryptIntegrationConfig(encryptionKey, data));
  return config ? createCloudflareRouting(config) : null;
}

interface CloudflareEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: { code?: number; message?: string }[];
  result_info?: { page?: number; total_pages?: number };
}

export function createCloudflareRouting(config: CloudflareRoutingConfig, fetchImpl: typeof fetch = fetch): MailRoutingAdapter {
  async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<CloudflareEnvelope<T>> {
    let response: Response;
    try {
      response = await fetchImpl(`${API}${path}`, {
        method,
        headers: { Authorization: `Bearer ${config.apiToken}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new MailRoutingError('Cloudflare nu răspunde. Încercați din nou.');
    }
    const data = (await response.json().catch(() => null)) as CloudflareEnvelope<T> | null;
    if (!response.ok || !data?.success) {
      const detail = (data?.errors ?? [])
        .map((error) => [error.code, error.message].filter(Boolean).join(': '))
        .join('; ')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 300);
      const hint = response.status === 401 || response.status === 403
        ? ' Verificați tokenul și permisiunile lui: Zone → Email Routing Rules: Edit și Account → Email Routing Addresses: Edit.'
        : '';
      throw new MailRoutingError(`Cloudflare a refuzat cererea (HTTP ${response.status})${detail ? `: ${detail}` : ''}.${hint}`);
    }
    return data;
  }

  const zone = `/zones/${encodeURIComponent(config.zoneId)}/email/routing`;
  const addresses = `/accounts/${encodeURIComponent(config.accountId)}/email/routing/addresses`;
  const requireWorker = () => {
    if (!config.workerName) throw new MailRoutingError('Completați numele Workerului în configurarea adaptorului.');
    return config.workerName;
  };

  async function listAddressRules(): Promise<MailAddressRule[]> {
    type Rule = { id?: string; tag?: string; enabled?: boolean; matchers?: { type?: string; field?: string; value?: string }[]; actions?: { type?: string; value?: string[] }[] };
    const result: MailAddressRule[] = [];
    for (let page = 1; page <= 20; page++) {
      const data = await call<Rule[]>('GET', `${zone}/rules?per_page=50&page=${page}`);
      for (const rule of data.result ?? []) {
        const matcher = rule.matchers?.length === 1 ? rule.matchers[0] : null;
        const id = rule.id ?? rule.tag;
        if (!id || matcher?.type !== 'literal' || matcher.field !== 'to' || !matcher.value) continue;
        const worker = rule.actions?.find((action) => action.type === 'worker')?.value?.[0] ?? null;
        result.push({ id, address: matcher.value.toLowerCase(), enabled: Boolean(rule.enabled), worker });
      }
      if (page >= (data.result_info?.total_pages ?? 1)) break;
    }
    return result;
  }

  return {
    name: 'Cloudflare',
    workerName: config.workerName,
    async status() {
      let settings: { enabled?: boolean; status?: string };
      try {
        settings = (await call<typeof settings>('GET', zone)).result ?? {};
      } catch (error) {
        if (error instanceof MailRoutingError) throw new MailRoutingError(`Citirea stării Email Routing pentru zona configurată: ${error.message}`);
        throw error;
      }
      let catchAll: { enabled?: boolean; actions?: { type?: string; value?: string[] }[] };
      try {
        catchAll = (await call<typeof catchAll>('GET', `${zone}/rules/catch_all`)).result ?? {};
      } catch (error) {
        if (error instanceof MailRoutingError) throw new MailRoutingError(`Citirea regulii catch-all pentru zona configurată: ${error.message}`);
        throw error;
      }
      const worker = catchAll.actions?.find((action) => action.type === 'worker')?.value?.[0] ?? null;
      return { enabled: Boolean(settings.enabled), status: settings.status ?? 'necunoscut', catchAllEnabled: Boolean(catchAll.enabled), catchAllWorker: worker };
    },
    async routeAllToWorker() {
      await call('PUT', `${zone}/rules/catch_all`, {
        name: 'Platforma parohiei',
        enabled: true,
        matchers: [{ type: 'all' }],
        actions: [{ type: 'worker', value: [requireWorker()] }],
      });
    },
    async disableCatchAll() {
      await call('PUT', `${zone}/rules/catch_all`, {
        name: 'Platforma parohiei',
        enabled: false,
        matchers: [{ type: 'all' }],
        actions: [{ type: 'drop' }],
      });
    },
    listAddressRules,
    async routeAddressToWorker(address, known) {
      const target = address.toLowerCase();
      const body = {
        name: `Platforma parohiei: ${target}`,
        enabled: true,
        matchers: [{ type: 'literal', field: 'to', value: target }],
        actions: [{ type: 'worker', value: [requireWorker()] }],
      };
      const existing = (known ?? await listAddressRules()).find((rule) => rule.address === target);
      if (existing) await call('PUT', `${zone}/rules/${encodeURIComponent(existing.id)}`, body);
      else await call('POST', `${zone}/rules`, body);
    },
    async removeAddressRules(address, known) {
      const target = address.toLowerCase();
      const rules = (known ?? await listAddressRules()).filter((rule) => rule.address === target);
      for (const rule of rules) await call('DELETE', `${zone}/rules/${encodeURIComponent(rule.id)}`);
      return rules.length;
    },
    async listDestinations() {
      const result: MailDestination[] = [];
      for (let page = 1; page <= 20; page++) {
        const data = await call<{ email?: string; verified?: string | null }[]>('GET', `${addresses}?per_page=50&page=${page}`);
        for (const item of data.result ?? []) {
          if (item.email) result.push({ email: item.email.toLowerCase(), verified: Boolean(item.verified) });
        }
        if (page >= (data.result_info?.total_pages ?? 1)) break;
      }
      return result;
    },
    async addDestination(email) {
      await call('POST', addresses, { email });
    },
  };
}
