import type { APIRoute } from 'astro';
import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { isSameOrigin, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  INTEGRATIONS,
  integrationIsComplete,
  type IntegrationKey,
  type IntegrationValues,
} from '../../../lib/integrations/config';

function isIntegrationKey(value: unknown): value is IntegrationKey {
  return typeof value === 'string' && INTEGRATIONS.some((integration) => integration.key === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

  if (body.action !== 'save' || typeof body.enabled !== 'boolean' || !isRecord(body.config)) {
    return jsonResponse({ error: 'Date de configurare invalide.' }, 400);
  }
  if (!APP_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse({ error: 'Cheia master nu este configurată în Worker.' }, 503);
  }

  const definition = INTEGRATIONS.find((integration) => integration.key === key)!;
  const supplied: IntegrationValues = {};
  for (const field of definition.fields) {
    const value = body.config[field.key];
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
  if (!integrationIsComplete(key, merged)) {
    return jsonResponse({ error: 'Completați toate câmpurile obligatorii înainte de salvare.' }, 400);
  }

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