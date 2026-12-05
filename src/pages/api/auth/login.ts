import type { APIRoute } from 'astro';
import { DEVELOPER_BYPASS_LOGIN_GUARD, DEVELOPER_PASSWORD, DEVELOPER_USERNAME } from 'astro:env/server';
import { clientKey } from '../../../lib/auth/crypto';
import { createDbAccountDirectory, createDbLoginGuard } from '../../../lib/auth/db-store';
import {
  createDeveloperSessionToken,
  DEVELOPER_SESSION_COOKIE,
  DEVELOPER_SESSION_TTL_SECONDS,
} from '../../../lib/auth/developer-session';
import { developerFromEnv, login } from '../../../lib/auth/login';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import { DEVELOPER_HOME, HOME_AFTER_LOGIN } from '../../../lib/permissions/routes';
import { LOCK_COOKIE_OPTIONS, UNLOCK_COOKIE, UNLOCK_TTL_SECONDS } from '../../../lib/auth/app-lock';

export const POST: APIRoute = async ({ request, locals, redirect, clientAddress, cookies }) => {
  const form = await request.formData().catch(() => null);
  const identifier = form?.get('identificator');
  const password = form?.get('parola');
  if (typeof identifier !== 'string' || typeof password !== 'string' || identifier.length > 254) {
    return redirect('/?eroare=date', 303);
  }

  const developer = developerFromEnv(DEVELOPER_USERNAME, DEVELOPER_PASSWORD, DEVELOPER_BYPASS_LOGIN_GUARD);
  let admin: ReturnType<typeof createSupabaseAdminClient> | undefined;
  const getAdmin = () => (admin ??= createSupabaseAdminClient());

  try {
    const outcome = await login(
      {
        guard: createDbLoginGuard(getAdmin),
        directory: createDbAccountDirectory(getAdmin, locals.personalData),
        provider: locals.auth,
        developer,
      },
      await clientKey(clientAddress, locals.personalData?.guardKey),
      identifier,
      password,
    );
    switch (outcome.status) {
      case 'ok':
        cookies.delete(DEVELOPER_SESSION_COOKIE, { path: '/' });
        if (locals.appLock) {
          cookies.set(UNLOCK_COOKIE, await locals.appLock.unlockValue(), { ...LOCK_COOKIE_OPTIONS, maxAge: UNLOCK_TTL_SECONDS });
        }
        return redirect(HOME_AFTER_LOGIN, 303);
      case 'developer_readonly':
        if (!developer) return redirect('/?eroare=serviciu', 303);
        cookies.set(DEVELOPER_SESSION_COOKIE, await createDeveloperSessionToken(developer), {
          path: '/',
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          maxAge: DEVELOPER_SESSION_TTL_SECONDS,
        });
        return redirect(DEVELOPER_HOME, 303);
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
