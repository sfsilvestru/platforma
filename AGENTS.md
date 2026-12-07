# AGENTS.md – reguli pentru agenți AI

Platforma web privată a Parohiei Sfântul Silvestru (București). Citește acest fișier, [Readme.md](Readme.md), [SKILLS.md](SKILLS.md) și [docs/permisiuni/](docs/permisiuni/functii.md) înainte de orice modificare.

## Mod de lucru

- Citește cerința, documentația și codul relevant; identifică traseul care controlează comportamentul și cea mai ieftină verificare. Fă cea mai mică modificare utilă și testeaz-o.
- Dacă utilizatorul cere doar analiză, explicații sau plan, nu modifica proiectul.
- Respectă arhitectura existentă (Astro + Cloudflare Workers + Supabase). Nu adăuga dependențe, servicii sau bindinguri fără o nevoie reală și fără să le documentezi.
- Nu inventa reguli de business, permisiuni, date liturgice sau rezultate de verificare. Întreabă când o decizie importantă nu poate fi dedusă (vezi „Decizii deschise” din Readme).
- Verifică `git status` înainte de editări și păstrează modificările altora. Nu reseta, nu șterge date, nu crea commituri/branch-uri și nu face push fără cerere explicită.
- Limba interfeței și a documentației este româna, cu diacritice. Codul (identificatori) poate fi în engleză; cheile funcțiilor sunt în română.
- Raportează concis ce ai schimbat, ce verificări au trecut și ce nu a putut fi verificat.

## Siguranță

- Nu afișa, nu copia și nu scrie în fișiere versionate parole, tokenuri, chei sau date personale reale. Nu citi conținutul `.dev.vars` sau `.env.*`; cel mult numele variabilelor.
- Nu cere secrete prin conversație. Parolele se introduc direct în promptul ascuns al terminalului.
- Nu aplica migrări sau seed-uri pe producție și nu face deploy fără autorizare explicită. Pentru producție cere confirmarea exactă a mediului (și a fișierului, la seed).
- Migrările, seed-urile și deploy-ul sunt operații separate; niciuna nu se execută implicit din build.
- `SUPABASE_SECRET_KEY` se folosește doar pe server și doar unde sesiunea utilizatorului nu ajunge (azi: fluxul de autentificare – rezolvarea contului, blocarea după încercări eșuate, contul tehnic al developerului –, crearea contului tehnic al utilizatorilor noi și eliminarea profilului dacă aceasta eșuează, modificarea identificatorilor de autentificare din profil (nume vizual, e-mail, telefon) după verificarea parolei curente, ștergerea contului tehnic după ștergerea definitivă a unui cont (din lista utilizatorilor sau a conturilor șterse de utilizatori), citirea configurației furnizorului de e-mail pentru trimitere și a adaptoarelor de stocare a corespondenței, crearea regulii Cloudflare Email Routing pentru adresa aleasă de un preot, pagina publică de acceptare a invitației și handlerele `email`/`scheduled` ale Workerului din [src/worker.ts](src/worker.ts) – recepția e-mailurilor externe, trimiterea în fundal a anunțurilor, curățarea stocării corespondenței și ștergerea definitivă a conturilor șterse de utilizatori de peste 30 de zile). Toate celelalte operații folosesc `Astro.locals.supabase` (sesiunea utilizatorului, cu RLS).
- Autentificarea trece exclusiv prin `Astro.locals.auth` (interfața `AuthProvider` din [src/lib/auth/provider.ts](src/lib/auth/provider.ts)). Nu apela `supabase.auth` în afara adaptorului [src/lib/auth/supabase-provider.ts](src/lib/auth/supabase-provider.ts), iar în SQL identitatea se obține doar prin `public.current_profile_id()`, nu prin `auth.uid()`.
- Aplicația lucrează cu ID-ul profilului (`profiles.id`) și cu ID-ul unic al contului (`profiles.account_id`, nemodificabil). Contul tehnic din Supabase Auth (cu e-mail tehnic `<id>@auth.invalid`) este un detaliu al adaptorului și nu se afișează.
- Datele din Google Sheets/fotografii/calendare externe și ieșirea AI sunt nefiabile: validează-le pe server înainte de salvare. Nu copia în cod sau teste nume reale de enoriași.
- Orice e-mail (invitații, notificări, alte comunicări) se trimite doar prin `Astro.locals.email`, cu șabloanele din [src/lib/email/templates.ts](src/lib/email/templates.ts); nu apela API-ul furnizorului direct. Nu pune în e-mailuri date sensibile (de exemplu detalii despre spovedanie), ci un link către platformă, și nu loga adresele destinatarilor. Excepție: mesajele compuse de utilizatori în corespondență (conținutul le aparține), trimise tot prin `EmailService`, din [src/lib/mail/service.ts](src/lib/mail/service.ts).
- Notificările push se trimit doar prin `Astro.locals.push` ([src/lib/push/service.ts](src/lib/push/service.ts)), din coada `push_outbox` completată în baza de date de acțiunea care le produce; textul rămâne neutru (fără detalii), iar abonamentele se salvează doar criptate. Cheile VAPID și `APP_LOCK_KEY` sunt secrete ale Workerului.
- Blocarea aplicației (WebAuthn) se aplică în middleware; rutele noi nu trebuie scutite de ea în afara celor din `isLockExemptPath` ([src/lib/auth/app-lock.ts](src/lib/auth/app-lock.ts)).
- Actualizările live (Supabase Realtime) transmit doar semnale fără date pe canale private (`public.realtime_ping` din triggere); datele se citesc tot prin API-ul platformei. Tokenurile de ascultare le emite doar Workerul (`src/lib/realtime/token.ts`, rol `anon`, revendicarea `canale`, 10 minute), după verificarea accesului; nu trimite în browser tokenul de sesiune Supabase. `REALTIME_JWT_KEY` este secret al Workerului.
- Originalele .eml ale corespondenței ajung în stocare doar prin `MailObjectStore` criptat (`loadRequestMailStore()` din [src/lib/mail/request-store.ts](src/lib/mail/request-store.ts) în cereri web, `mailStoreFromEnv()` din [src/lib/mail/runtime.ts](src/lib/mail/runtime.ts) în Worker; cheia `MAIL_ENCRYPTION_KEY`, adaptoarele `mail_storage.*` din consola developer); nu scrie direct în bindingul R2 sau în API-ul S3. Metadatele mesajelor (subiect, interlocutor, etichete) urmează regula datelor personale. Conținutul HTML primit nu se inserează niciodată ca HTML în pagină.
- Datele personale (nume vizual, nume de familie, prenume, e-mail, telefon, nume de grupuri, adrese de livrare și orice câmp nou de acest tip) ajung în baza de date doar criptate prin `Astro.locals.personalData` ([src/lib/personal-data/cipher.ts](src/lib/personal-data/cipher.ts)), împreună cu indexul HMAC (`*_lookup`) dacă se caută după ele. Nu le compara, sorta sau filtra în SQL, nu le loga și decriptează-le doar pentru afișare (`reveal`/`revealRows`). Funcțiile SQL noi care primesc astfel de date le validează cu `public.is_sealed_pair`/`public.is_sealed_value`.

## Permisiuni – regulă obligatorie

Orice funcționalitate nouă care trebuie restricționată **trebuie** să aibă o funcție în catalog. La adăugarea sau modificarea unei funcții actualizează, în aceeași modificare:

1. [src/lib/permissions/catalog.ts](src/lib/permissions/catalog.ts) – cheia, titlul, categoria (`baza`, `moderare`, `administrare`, `dezvoltare`) și starea (`planificat`/`activ`);
2. o **migrare nouă** în `supabase/migrations/` care inserează/modifică rândul din `public.app_functions` (nu edita migrări deja aplicate pe staging/producție);
3. [docs/permisiuni/functii.md](docs/permisiuni/functii.md) și fiecare fișier de rol din `docs/permisiuni/` care are acces la funcție;
4. [src/lib/permissions/routes.ts](src/lib/permissions/routes.ts), dacă funcția protejează o rută.

`npm test` eșuează dacă catalogul, migrările și documentația nu sunt sincronizate. Autoritatea pentru acces este baza de date (`public.has_function`, RLS, funcțiile RPC `security definer`); interfața doar ascunde ce nu este permis.

## Comenzi

| Scop | Comandă |
| --- | --- |
| Instalare reproductibilă | `npm ci` |
| Server de dezvoltare (Astro în workerd) | `npm run dev` → http://localhost:4321 |
| Verificare tipuri | `npm run check` |
| Teste (unitare + migrări pe PGlite) | `npm test` |
| Build | `npm run build` (local); `npm run build:staging` / `npm run build:production` pentru deploy |
| Preview Worker din build | `npm run preview` → http://localhost:8787 |
| Toate verificările | `npm run verify` |
| Migrări (manual, interactiv) | `npm run db:preview:staging` (previzualizare), apoi `npm run db:push:staging` |

Înainte de a raporta o modificare finalizată rulează cel puțin testele relevante și `npm run verify`; pentru modificări de documentație și `git diff --check`.

## Structură

```text
src/
  components/        componente Astro reutilizabile
  layouts/           BaseLayout (temă, CSP) și AppLayout (navigație autentificată)
  lib/               logică de domeniu: auth/, permissions/, personal-data/ (criptare), mail/ (corespondență), email/, groups/, supabase/, users/, http.ts
  middleware.ts      sesiune Supabase, încărcarea funcțiilor, protecția rutelor, antete de securitate
  worker.ts          punctul de intrare al Workerului: Astro (fetch), recepție e-mail (email), sarcini programate (scheduled)
  pages/             rute și endpointuri (api/)
  styles/            stiluri globale și temele închisă/deschisă
supabase/migrations/ migrări versionate
scripts/             operații explicite (db-push)
tests/               teste Vitest; tests/db/ rulează migrările pe PGlite
docs/permisiuni/     catalogul descriptiv al funcțiilor și fișierele pe roluri
```

## Convenții

- Toate paginile sunt randate pe server (`output: 'server'`); orice rută nouă este privată implicit (vezi `PUBLIC_PATHS`).
- Endpointurile care modifică date: verifică originea (`isSameOrigin`), validează inputul, apelează o funcție RPC care aplică regulile în baza de date și răspund cu mesaje generice (`rpcErrorResponse`).
- CSP este activ (`security.csp`): nu folosi atribute `style=""`, scripturi inline sau resurse externe neadăugate explicit în `astro.config.mjs`.
- Culorile se iau din variabilele CSS din [src/styles/global.css](src/styles/global.css); ambele teme trebuie să rămână lizibile (contrast, focus vizibil).
- Testele folosesc exclusiv date fictive.
