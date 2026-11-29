import type { APIRoute } from 'astro';

export const POST: APIRoute = async ({ locals, redirect }) => {
  await locals.auth.signOut();
  return redirect('/', 303);
};
