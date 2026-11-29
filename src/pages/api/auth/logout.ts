import type { APIRoute } from 'astro';
import { DEVELOPER_SESSION_COOKIE } from '../../../lib/auth/developer-session';

export const POST: APIRoute = async ({ locals, redirect, cookies }) => {
  cookies.delete(DEVELOPER_SESSION_COOKIE, { path: '/' });
  if (!locals.readOnly) {
    await locals.auth.signOut().catch(() => undefined);
  }
  return redirect('/', 303);
};
