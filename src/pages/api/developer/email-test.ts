import type { APIRoute } from 'astro';
import { describeDeliveryError, EmailDeliveryError, EmailNotConfiguredError } from '../../../lib/email/provider';
import { renderEmail } from '../../../lib/email/templates';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { parseRequiredEmail } from '../../../lib/users/validation';

/** Trimite un e-mail de test prin furnizorul activ, pentru verificarea configurării (doar developer, prin rută). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const to = parseRequiredEmail(body.to);
  if (!to.ok) return jsonResponse({ error: to.error }, 400);

  try {
    await locals.email.send({
      to: to.value,
      ...renderEmail({
        subject: 'Test – e-mailurile platformei Parohiei Sfântul Silvestru',
        paragraphs: ['Acesta este un mesaj de test trimis din consola developer. Configurarea e-mailului funcționează.'],
        action: { label: 'Deschide platforma', url: url.origin },
      }),
      tags: ['test'],
    });
  } catch (error) {
    if (error instanceof EmailNotConfiguredError) return jsonResponse({ error: error.message }, 503);
    console.error('E-mailul de test a eșuat', { status: error instanceof EmailDeliveryError ? error.status : null });
    if (error instanceof EmailDeliveryError) return jsonResponse({ error: `Furnizorul a refuzat mesajul. ${describeDeliveryError(error)}` }, 502);
    return jsonResponse({ error: 'Trimiterea a eșuat dintr-un motiv neașteptat.' }, 502);
  }
  return jsonResponse({ ok: true });
};
