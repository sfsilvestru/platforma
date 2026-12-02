import type { APIRoute } from 'astro';
import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { describeDeliveryError, EmailDeliveryError } from '../../../lib/email/provider';
import { EMAIL_PROVIDERS } from '../../../lib/email/service';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  INTEGRATIONS,
  integrationProblem,
  type IntegrationKey,
  type IntegrationValues,
} from '../../../lib/integrations/config';
import { cloudflareRoutingFromValues, createCloudflareRouting } from '../../../lib/mail/cloudflare-routing';
import { checkMailStore, isMailStorageKey } from '../../../lib/mail/runtime';

function isIntegrationKey(value: unknown): value is IntegrationKey {
  return typeof value === 'string' && INTEGRATIONS.some((integration) => integration.key === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Verifică accesul la serviciu cu setările salvate (chiar dacă integrarea este oprită), fără a trimite date reale. */
async function testIntegration(key: IntegrationKey, values: IntegrationValues): Promise<string> {
  if (key.startsWith('email.')) {
    const provider = EMAIL_PROVIDERS[key]?.(values);
    if (!provider?.check) throw new Error('Testul nu este disponibil pentru acest furnizor.');
    await provider.check();
    return `Conexiune reușită cu ${provider.name}. Trimiteți și un e-mail de test.`;
  }
  if (isMailStorageKey(key)) {
    await checkMailStore(key, values);
    return 'Stocarea funcționează: un obiect de test a fost scris, citit și șters.';
  }
  if (key === 'mail_dns.cloudflare') {
    const config = cloudflareRoutingFromValues(values);
    if (!config) throw new Error('Setările sunt incomplete.');
    const status = await createCloudflareRouting(config).status();
    return `Email Routing: ${status.enabled ? 'activ' : 'inactiv'} (${status.status}); catch-all: ${
      status.catchAllEnabled && status.catchAllWorker ? `Worker „${status.catchAllWorker}”` : 'nu trimite la un Worker'
    }.`;
  }
  throw new Error('Testul nu este disponibil pentru această integrare.');
}

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body) || !isIntegrationKey(body.key) || typeof body.action !== 'string') {
    return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  }
  const key = body.key;

  if (body.action === 'toggle') {
    if (typeof body.enabled !== 'boolean') return jsonResponse({ error: 'Stare invalidă.' }, 400);
    if (body.enabled && !APP_CONFIG_ENCRYPTION_KEY) {
      return jsonResponse({ error: 'Cheia master nu este configurată în Worker.' }, 503);
    }
    const { error } = await locals.supabase.rpc('set_integration_enabled', {
      p_key: key,
      p_enabled: body.enabled,
    });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action === 'clear') {
    const { error } = await locals.supabase.rpc('clear_integration_config', { p_key: key });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action !== 'save' && body.action !== 'test') {
    return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  }
  if (body.action === 'save' && (typeof body.enabled !== 'boolean' || !isRecord(body.config))) {
    return jsonResponse({ error: 'Date de configurare invalide.' }, 400);
  }
  if (!APP_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse({ error: 'Cheia master nu este configurată în Worker.' }, 503);
  }

  const definition = INTEGRATIONS.find((integration) => integration.key === key)!;
  const supplied: IntegrationValues = {};
  const config = isRecord(body.config) ? body.config : {};
  for (const field of definition.fields) {
    const value = config[field.key];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || value.length > 4096) {
      return jsonResponse({ error: `Valoare invalidă pentru „${field.label}”.` }, 400);
    }
    supplied[field.key] = value.trim();
  }

  const { data: encryptedCurrent, error: loadError } = await locals.supabase.rpc('get_integration_config', { p_key: key });
  if (loadError) return rpcErrorResponse(loadError);

  let current: IntegrationValues = {};
  if (typeof encryptedCurrent === 'string' && encryptedCurrent) {
    try {
      current = await decryptIntegrationConfig(APP_CONFIG_ENCRYPTION_KEY, encryptedCurrent);
    } catch (error) {
      console.error('Configurarea integrării nu a putut fi decriptată', {
        key,
        message: error instanceof Error ? error.message : 'necunoscut',
      });
      return jsonResponse({ error: 'Configurarea existentă nu poate fi citită. Verificați cheia master.' }, 503);
    }
  }

  const merged = { ...current, ...supplied };
  if (body.action === 'test') {
    try {
      return jsonResponse({ message: await testIntegration(key, merged) });
    } catch (error) {
      const message = error instanceof EmailDeliveryError
        ? describeDeliveryError(error)
        : error instanceof Error ? error.message : 'Testul a eșuat.';
      console.error('Testul integrării a eșuat', { key, status: error instanceof EmailDeliveryError ? error.status : null });
      return jsonResponse({ error: message }, 502);
    }
  }

  const problem = integrationProblem(key, merged);
  if (problem) return jsonResponse({ error: problem }, 400);

  let encryptedConfig: string;
  try {
    encryptedConfig = await encryptIntegrationConfig(APP_CONFIG_ENCRYPTION_KEY, merged);
  } catch (error) {
    console.error('Criptarea configurării integrării a eșuat', {
      key,
      message: error instanceof Error ? error.message : 'necunoscut',
    });
    return jsonResponse({ error: 'Configurarea nu poate fi criptată. Verificați cheia master.' }, 503);
  }

  const { error } = await locals.supabase.rpc('set_integration_config', {
    p_key: key,
    p_enabled: body.enabled,
    p_encrypted_config: encryptedConfig,
  });
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};