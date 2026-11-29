import type { APIRoute } from 'astro';
import { DEVELOPER_BYPASS_LOGIN_GUARD, DEVELOPER_PASSWORD, DEVELOPER_USERNAME } from 'astro:env/server';
import { clientKey } from '../../../lib/auth/crypto';
import { createDbAccountDirectory, createDbLoginGuard } from '../../../lib/auth/db-store';
import { developerFromEnv, login } from '../../../lib/auth/login';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import { HOME_AFTER_LOGIN } from '../../../lib/permissions/routes';

export const POST: APIRoute = async ({ request, locals, redirect, clientAddress }) => {
  const form = await request.formData().catch(() => null);
  const identifier = form?.get('identificator');
  const password = form?.get('parola');
  if (typeof identifier !== 'string' || typeof password !== 'string' || identifier.length > 254) {
    return redirect('/?eroare=date', 303);
  }

  const admin = createSupabaseAdminClient();
  try {
    const outcome = await login(
      {
        guard: createDbLoginGuard(admin),
        directory: createDbAccountDirectory(admin),
        provider: locals.auth,
        developer: developerFromEnv(DEVELOPER_USERNAME, DEVELOPER_PASSWORD, DEVELOPER_BYPASS_LOGIN_GUARD),
      },
      await clientKey(clientAddress),
      identifier,
      password,
    );
    switch (outcome.status) {
      case 'ok':
        return redirect(HOME_AFTER_LOGIN, 303);
      case 'blocked':
        return redirect('/?eroare=blocat', 303);
      case 'invalid':
        return redirect('/?eroare=date', 303);
      case 'unavailable':
        return redirect('/?eroare=serviciu', 303);
    }
  } catch (error) {
    console.error('Autentificare eșuată din cauza unei erori interne', {
      message: error instanceof Error ? error.message : 'necunoscut',
    });
    return redirect('/?eroare=serviciu', 303);
  }
};
