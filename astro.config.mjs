// @ts-check
import { defineConfig, envField } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  output: 'server',
  // Imaginile vor fi servite prin Cloudinary; nu activăm bindingul Cloudflare Images.
  adapter: cloudflare({ imageService: 'passthrough' }),
  // Autentificarea folosește cookie-urile Supabase; sesiunile Astro (KV) nu sunt necesare.
  session: false,
  security: {
    checkOrigin: true,
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data: https://res.cloudinary.com",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ],
    },
  },
  env: {
    // Toate variabilele sunt citite la rulare din mediul Workerului (nu se includ în build).
    schema: {
      SUPABASE_URL: envField.string({ context: 'server', access: 'secret', url: true }),
      SUPABASE_PUBLISHABLE_KEY: envField.string({ context: 'server', access: 'secret' }),
      SUPABASE_SECRET_KEY: envField.string({ context: 'server', access: 'secret' }),
      AUTH_PROVIDERS: envField.string({ context: 'server', access: 'secret', default: '' }),
      DEVELOPER_USERNAME: envField.string({ context: 'server', access: 'secret', optional: true }),
      DEVELOPER_PASSWORD: envField.string({ context: 'server', access: 'secret', optional: true }),
      DEVELOPER_BYPASS_LOGIN_GUARD: envField.boolean({ context: 'server', access: 'secret', default: false }),
      BREVO_API_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      EMAIL_FROM_ADDRESS: envField.string({ context: 'server', access: 'secret', optional: true }),
      EMAIL_FROM_NAME: envField.string({ context: 'server', access: 'secret', default: 'Parohia Sfântul Silvestru' }),
    },
  },
  // Nu se randează Markdown cu cod; Shiki ar necesita stiluri inline incompatibile cu CSP.
  markdown: { syntaxHighlight: false },
});
