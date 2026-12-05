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
        // `blob:` doar pentru previzualizarea locală a atașamentelor din corespondență.
        "img-src 'self' data: blob: https://res.cloudinary.com",
        "media-src 'self' blob:",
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
      APP_CONFIG_ENCRYPTION_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      PERSONAL_DATA_ENCRYPTION_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      DEVELOPER_USERNAME: envField.string({ context: 'server', access: 'secret', optional: true }),
      DEVELOPER_PASSWORD: envField.string({ context: 'server', access: 'secret', optional: true }),
      DEVELOPER_BYPASS_LOGIN_GUARD: envField.boolean({ context: 'server', access: 'secret', default: false }),
      // Notificări push (Web Push): cheile se generează cu `npm run keys:generate`.
      VAPID_PUBLIC_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      VAPID_PRIVATE_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      VAPID_SUBJECT: envField.string({ context: 'server', access: 'secret', optional: true }),
      // Semnătura cookie-urilor de blocare a aplicației instalate.
      APP_LOCK_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
      // Semnătura tokenurilor Realtime emise de Worker: JWK ES256 (cu kid) importat în Supabase sau secretul JWT vechi.
      REALTIME_JWT_KEY: envField.string({ context: 'server', access: 'secret', optional: true }),
    },
  },
  // Nu se randează Markdown cu cod; Shiki ar necesita stiluri inline incompatibile cu CSP.
  markdown: { syntaxHighlight: false },
});
