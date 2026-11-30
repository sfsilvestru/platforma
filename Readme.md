# Platforma Web Sfântul Silvestru

Platformă web privată pentru comunitatea Parohiei Sfântul Silvestru din București. Accesul este permis doar utilizatorilor autentificați, în funcție de rol și de funcțiile (privilegiile) primite. Înscrierea se face doar prin invitație sau manual.

> Documentație pentru dezvoltatori. Regulile pentru agenți AI sunt în [AGENTS.md](AGENTS.md), iar rețetele de lucru în [SKILLS.md](SKILLS.md).

## Stare

| Componentă | Stare |
| --- | --- |
| Schelet Astro + Cloudflare Workers, teme închisă (implicit) / deschisă | gata |
| Autentificare cu ID cont, nume vizual, telefon sau e-mail + parolă | gata, netestată pe un proiect Supabase real |
| Blocare după încercări eșuate (5 în 10 minute → 10 minute) | gata, testat pe PGlite |
| Cont developer din variabilele Workerului | gata, netestat pe un proiect Supabase real |
| Roluri, titluri și funcții în baza de date (RLS + RPC) | gata, testat pe PGlite |
| Consola ascunsă `/admin/developer`, pe taburi: privilegii, creare utilizatori, funcții, integrări | gata |
| Creare manuală de conturi și invitații prin e-mail (Brevo) | gata, netestată cu Brevo real |
| Configurări OAuth, Brevo, Cloudinary și R2 în panoul developer, secrete criptate în DB | gata; necesită cheia master Worker; conexiunile OAuth și foto rămân de integrat |
| Avizier (structura paginii: anunțuri stânga, program liturgic dreapta) | doar structura |
| Programator spovedanie: grilă săptămânală, sloturi individuale grupate sub sesiuni, rezervare atomică și ocupare live | gata; asignare de un singur duhovnic per enoriaș, schimbare din profil cu anularea rezervărilor viitoare la alți preoți; interval minim configurabil per preot (implicit 5 zile); polling 2s cu locuri libere / 60s după rezervare sau când toate sunt ocupate, cu pauză după 15s desktop sau 20s mobil fără activitate |
| Cateheza copii/adulți, Formulare pomelnic | pagini de așteptare |
| Autentificare Google/Facebook | provider-ele se configurează și se afișează din DB; fluxul OAuth este planificat |
| Editor program liturgic (calendar ortodox, import din fotografie) | planificat |

Programul titularului se asociază cu profilul activ de preot al cărui nume vizual corespunde numelui afișat (prefixul „Pr.” este opțional). Până la implementarea programului liturgic, blocajele de slujbă se introduc manual în fiecare calendar de spovedanie; nu există încă o sursă comună din care să fie sincronizate.

Un enoriaș este asignat unui singur duhovnic: asignarea se face la prima rezervare sau din profil și poate fi schimbată cu confirmare. Schimbarea anulează programările viitoare la ceilalți preoți. Fiecare preot configurează intervalul minim dintre programările enoriașilor asignați lui, între 1 și 365 de zile calendaristice (implicit 5); schimbarea sau anularea unei programări eliberează intervalul respectiv.

Lista completă a funcțiilor și a stării lor: [docs/permisiuni/functii.md](docs/permisiuni/functii.md).

## Arhitectură

- **Astro 7** cu randare pe server (`output: 'server'`) și adaptorul **@astrojs/cloudflare**, rulat pe **Cloudflare Workers**. Sesiunile Astro (KV) și Cloudflare Images nu sunt activate.
- **Supabase**: PostgreSQL + Auth. Sesiunea este ținută în cookie-uri `httpOnly` prin `@supabase/ssr`. Regulile de acces stau în baza de date (RLS și funcții `security definer`).
- **Strat de autentificare** ([src/lib/auth/](src/lib/auth/provider.ts)): aplicația folosește doar interfața `AuthProvider`; implementarea curentă este [supabase-provider.ts](src/lib/auth/supabase-provider.ts). Pentru migrarea pe alt furnizor se înlocuiesc adaptorul și funcția SQL `public.current_profile_id()`.
- **Middleware** ([src/middleware.ts](src/middleware.ts)): validează sesiunea, încarcă profilul (`my_profile()`) și funcțiile utilizatorului (`my_functions()`), protejează rutele și adaugă antete de securitate. Orice rută este privată, cu excepția `/` (autentificare) și `/api/auth/login`.
- **Securitate**: CSP generat de Astro (hash-uri pentru scripturi/stiluri), verificare de origine pentru formulare și endpointuri, `X-Frame-Options: DENY`, `noindex` în toate mediile.
- **Integrări**: configurațiile OAuth, Brevo, Cloudinary și R2 sunt gestionate în consola developer, criptate AES-GCM în Supabase. `APP_CONFIG_ENCRYPTION_KEY` rămâne un secret Cloudflare separat pentru fiecare mediu. OAuth-ul și adaptorul de upload foto nu sunt încă implementate; configurarea lor nu activează singură aceste fluxuri.

### Roluri, titluri și funcții

| Nivel | Cum se obține | Ce înseamnă |
| --- | --- | --- |
| Enoriaș | rol de bază implicit | funcțiile de bază |
| Preot | rol setat de developer | funcțiile de bază; poate primi funcții individuale de la developer |
| Moderator | automat, pentru un enoriaș cu cel puțin o funcție acordată | funcțiile primite |
| Administrator | titlu ales de developer, doar pentru preoți | implicit toate funcțiile de moderare și administrare; deleagă funcții de moderare enoriașilor |
| Developer | variabilele Workerului `DEVELOPER_USERNAME` / `DEVELOPER_PASSWORD` | tot, inclusiv panoul `/admin/developer` |

Detalii pe roluri în [docs/permisiuni/](docs/permisiuni/functii.md). Sursa canonică pentru cod este [src/lib/permissions/catalog.ts](src/lib/permissions/catalog.ts); `npm test` verifică sincronizarea cu migrările și documentația.

### Conturi și autentificare

- Fiecare cont are un **ID unic** (`profiles.account_id`): număr secvențial de 6 cifre, de la `100001`, atribuit automat, nemodificabil și nereutilizat. Este afișat utilizatorului și poate fi folosit la autentificare.
- Identificatori acceptați la autentificare: ID cont, nume vizual (unic), telefon sau e-mail (ambele opționale, stocate în profil).
- Supabase Auth cere e-mail sau telefon pentru fiecare cont. Adaptorul creează în fundal un cont tehnic cu același ID ca profilul și e-mailul tehnic `<id-profil>@auth.invalid` (domeniu rezervat, care nu primește mesaje). Nu este afișat și nu se folosește în afara adaptorului.
- **Blocare după încercări eșuate** (similar fail2ban): 5 eșecuri în 10 minute de pe aceeași conexiune → blocare 10 minute. Conexiunea este identificată prin hash-ul adresei IP (IPv6 grupat pe /64); adresa nu se stochează. Valorile sunt în `LOGIN_GUARD` din [src/lib/auth/login.ts](src/lib/auth/login.ts). Un login reușit resetează contorul.

### Crearea utilizatorilor

Din consola developer, tabul **Creare utilizatori** (`/admin/developer?tab=creare`):

- **Manual:** nume vizual și parolă inițială obligatorii (buton de generare), e-mail și telefon opționale, rol de bază. Contul primește imediat ID-ul unic, afișat o singură dată împreună cu parola, pentru a fi comunicate personal.
- **Invitație:** doar adresa de e-mail (și rolul). Se trimite prin Brevo un link `/invitatie?token=…`, valabil 7 zile și de unică folosință; în baza de date se păstrează doar hash-ul tokenului. Invitatul își alege numele vizual, telefonul (opțional) și parola și este autentificat automat. O invitație nouă pentru aceeași adresă o anulează pe cea veche; invitațiile în așteptare pot fi anulate din consolă. Dacă trimiterea e-mailului eșuează, invitația este anulată automat.

Regulile sunt aplicate în baza de date (`public.create_profile`, `public.create_invitation`): sunt necesare funcțiile `utilizatori.creare_manuala`, respectiv `utilizatori.invitare`, iar rolul de preot poate fi ales doar de developer.

### Contul developer

Developerul principal se autentifică doar cu `DEVELOPER_USERNAME` și `DEVELOPER_PASSWORD` (secrete ale Workerului). La prima autentificare se creează automat profilul developer (cu numele vizual egal cu `DEVELOPER_USERNAME`) și contul tehnic; la schimbarea parolei în variabile, contul tehnic se actualizează la următoarea autentificare. Parola trebuie să aibă minim 12 caractere, cu litere și cifre (politica Supabase).

Dacă developerul a fost blocat după încercări eșuate, setați `DEVELOPER_BYPASS_LOGIN_GUARD=true`: developerul se poate autentifica oricum (cu datele corecte), iar autentificarea reușită resetează blocarea. Readuceți valoarea la `false` imediat după: cât timp este `true`, numele developerului nu mai este protejat de blocare.

**Mod doar citire.** Datele developerului sunt verificate doar cu variabilele Workerului, fără baza de date. Dacă baza de date sau Supabase Auth nu răspund (timeout 8 secunde), developerul primește în loc de eroare o sesiune de urgență: cookie `httpOnly` semnat HMAC de Worker cu o cheie derivată din `DEVELOPER_USERNAME`/`DEVELOPER_PASSWORD`, valabil 4 ore. În acest mod:

- se deschide `/admin/developer` cu un avertisment, fără date din baza de date;
- orice cerere care nu este de citire (`POST`, `PUT`, `DELETE`…), cu excepția ieșirii din cont, primește `503`, iar controalele sunt dezactivate;
- nu există sesiune Supabase, deci baza de date nu poate fi modificată nici direct;
- schimbarea variabilelor developerului invalidează imediat sesiunile de urgență.

Pentru acces complet, după restabilirea conexiunii: ieșire din cont și autentificare din nou. Parola greșită este refuzată și în acest mod; dacă baza de date nu răspunde, încercările eșuate nu pot fi numărate.

Alți developeri se pot adăuga doar prin SQL (`update public.profiles set is_developer = true where account_id = …`).

## Cerințe

- Node.js `22.23.4` sau mai nou (vezi [.nvmrc](.nvmrc)), npm 10+. Versiunile dependențelor sunt fixate; folosiți `npm ci`.
- Un proiect Supabase pentru staging și unul pentru producție (separate).
- Cont Cloudflare cu Workers.

Scripturile de instalare pentru `workerd` și `esbuild` sunt aprobate explicit în `allowScripts` din `package.json`.

## Configurare locală

```sh
npm ci
cp .dev.vars.example .dev.vars   # completați cu valorile proiectului de STAGING
npm run dev                      # http://localhost:4321
```

Variabile ale Workerului (toate citite la rulare, nu incluse în build; aceleași nume în `.dev.vars` local):

| Variabilă | Obligatorie | Unde o găsiți | Descriere |
| --- | --- | --- | --- |
| `SUPABASE_URL` | da | Supabase → Project Settings → Data API (`https://<ref>.supabase.co`) | URL-ul API al proiectului |
| `SUPABASE_PUBLISHABLE_KEY` | da | Supabase → Project Settings → API Keys (`sb_publishable_…`) | cheia folosită cu sesiunea utilizatorului (RLS) |
| `SUPABASE_SECRET_KEY` | da | Supabase → Project Settings → API Keys → Secret keys (`sb_secret_…`) | doar pe server, pentru fluxul de autentificare |
| `APP_CONFIG_ENCRYPTION_KEY` | da pentru integrări | generată cu `openssl rand -base64 32`; Cloudflare → Worker → Settings → Variables and Secrets (**Secret**) | cheie master AES-GCM pentru configurări OAuth, Brevo și stocare, salvate criptat în Supabase; folosiți valori diferite pentru fiecare mediu |
| `DEVELOPER_USERNAME` | da, pentru acces developer | ales de voi | numele de autentificare și numele vizual al developerului |
| `DEVELOPER_PASSWORD` | da, pentru acces developer | alesă de voi (≥ 12 caractere, litere și cifre) | parola developerului |
| `DEVELOPER_BYPASS_LOGIN_GUARD` | nu (implicit `false`) | — | `true` doar temporar, pentru deblocarea developerului |

Credențialele serviciilor se introduc în consola developer → **Integrări** și se stochează criptat cu AES-GCM în Supabase. Secretele salvate nu pot fi citite înapoi din interfață; se pot înlocui sau șterge. Păstrați cheia master stabilă și faceți-i backup securizat separat; schimbarea ei fără recriptarea valorilor existente face acele configurări imposibil de decriptat. Fără cheia master, integrarea se oprește în siguranță. OAuth, Cloudinary și R2 au configurări pregătite în panou, dar fluxul OAuth și upload-ul foto trebuie implementate separat înainte de activare operațională.

`.dev.vars` și `.env.*` sunt ignorate de Git; se versionează doar fișierele `*.example`. Atenție: local se lucrează pe staging, deci orice scriere modifică date reale de test.

`npm run dev` rulează Astro în runtime-ul workerd. Pentru a verifica artefactul final folosiți `npm run preview` (build + `wrangler dev`, http://localhost:8787).

## Baza de date

Migrările sunt în [supabase/migrations/](supabase/migrations/). Configurația locală a CLI-ului este [supabase/config.jsonc](supabase/config.jsonc) (înscriere publică dezactivată, seed automat dezactivat).

### Aplicarea migrărilor

Operație manuală, separată de build și deploy. Fiecare mediu are fișierul său local (ignorat de Git), creat din exemplul versionat:

| Fișier | Variabilă | Unde o găsiți |
| --- | --- | --- |
| `.env.supabase.staging` / `.env.supabase.production` | `SUPABASE_PROJECT_REF` | Supabase → Project Settings → General → Project ID (20 de caractere) |
| | `SUPABASE_DB_URL` | Supabase → **Connect**, copiat exact (Direct connection sau Session pooler, port 5432), cu marcajul `[YOUR-DATABASE-PASSWORD]` (sau vechiul `[YOUR-PASSWORD]`) lăsat în locul parolei |
| | `SUPABASE_DB_CA_CERT` (opțional) | doar dacă Supabase schimbă certificatul: calea către noul certificat SSL din Supabase → Database Settings → SSL Configuration. Implicit se folosește [scripts/certs/supabase-root-2021.crt](scripts/certs/supabase-root-2021.crt) |

Parola bazei de date (Supabase → Project Settings → Database) nu se scrie nicăieri: scriptul o cere ascuns în terminal.

```sh
cp .env.supabase.staging.example .env.supabase.staging   # referința + URL copiat din Dashboard -> Connect
npm run db:preview:staging
npm run db:push:staging
```

Scriptul [scripts/db-push.mjs](scripts/db-push.mjs) validează mediul și ținta (conexiune directă sau Session pooler; Transaction pooler este refuzat), cere confirmarea numelui mediului, verifică accesibilitatea gazdei, cere parola PostgreSQL ascuns și o transmite către Supabase CLI doar prin `PGPASSWORD`. Pentru producție cere în plus referința proiectului și se rulează doar după verificarea pe staging, backup și aprobare.

Conexiunea directă `db.<ref>.supabase.co` are de obicei doar IPv6. Dacă nu are adresă IPv4, scriptul caută automat Session pooler-ul proiectului: contactează gazdele pooler Supabase din toate regiunile (maximum 6 simultan, timeout 6 s), cu TLS verificat complet (CA Supabase + nume gazdă), trimițând doar utilizatorul `postgres.<ref>`, fără parolă, și afișează gazda găsită înainte de confirmarea mediului. Este o euristică dependentă de Supabase, nu un API oficial; referința proiectului ajunge la gazdele contactate. Dacă nu găsește poolerul, puneți în `SUPABASE_DB_URL` URL-ul Session pooler din Dashboard → Connect.

Certificatul [scripts/certs/supabase-root-2021.crt](scripts/certs/supabase-root-2021.crt) (Supabase Root 2021 CA, valabil până în aprilie 2031) este public; a fost descărcat din locația oficială Supabase și verificat ca identic cu rădăcina prezentată de pooler (SHA-256 `80:70:25:AD:…:CA:FA`).

Previzualizarea (`supabase db push --dry-run`) se face cu `npm run db:preview:<mediu>`. Dacă se scrie totuși `npm run db:push:staging --dry-run`, opțiunea ajunge la npm, nu la script; scriptul detectează situația și face tot previzualizare.

> Transmiterea parolei prin `PGPASSWORD` către `supabase db push --remote=<url>` (CLI 3.x) trebuie confirmată la prima rulare pe staging.

### Seed-uri

Nu există seed-uri automate. Fișierele SQL locale stau în `seeds/` (ignorat de Git) și se rulează doar explicit; un runner dedicat va fi adăugat când va fi nevoie.

### Setări Supabase (per proiect, din Dashboard)

- Authentication → Sign In / Providers: **Allow new users to sign up = dezactivat**; providerul Email activ (conturile tehnice sunt create deja confirmate, deci nu se trimit e-mailuri); parolă minim 10 caractere cu litere și cifre.
- URL Configuration: Site URL = domeniul mediului.
- E-mailurile Supabase Auth nu se folosesc; invitațiile vor fi trimise prin Brevo de către platformă.
- Chei API: se folosesc cheile `sb_publishable_…` / `sb_secret_…`.

## Teste și verificări

```sh
npm run check    # tipuri Astro/TypeScript
npm test         # Vitest: logică, catalog permisiuni, script migrări, migrări + RLS pe PGlite
npm run build
npm run verify   # toate de mai sus
```

Testele de bază de date rulează migrările reale pe PGlite (PostgreSQL în WASM) cu o simulare minimă a schemei `auth` și a rolurilor Supabase. Ele nu înlocuiesc verificarea pe staging.

## Deploy

Nu se face deploy fără aprobare. Există două Workere, câte unul pe mediu; mediul se alege **la build** prin `CLOUDFLARE_ENV`, nu la deploy:

| Worker | Build command | Deploy command |
| --- | --- | --- |
| `platforma-staging` | `npm run build:staging` | `npx wrangler deploy` |
| `platforma-production` | `npm run build:production` | `npx wrangler deploy` |

Numele Workerului din Cloudflare trebuie să fie identic cu cel din [wrangler.jsonc](wrangler.jsonc) pentru mediul respectiv: `wrangler deploy` publică în Workerul cu numele din configurație, iar Workers Builds respinge build-ul dacă numele nu se potrivește. `wrangler deploy` fără build-ul anterior eșuează cu „The entry-point file at "@astrojs/cloudflare/entrypoints/server" was not found”, deoarece configurația finală este generată de build în `dist/server/wrangler.json`.

Variabilele și secretele se setează doar din consola Cloudflare (Worker → Settings → Variables and Secrets), separat pentru fiecare Worker; tipul **Secret** pentru chei și parole. Codul nu definește `vars`, iar `keep_vars: true` păstrează la deploy variabilele din consolă. Build-ul nu are nevoie de ele: sunt citite la rulare.

Din terminal (alternativ): `npm run deploy:staging` sau `npm run deploy:production`, după `npm run verify`.

Deblocarea developerului: în consola Workerului setați `DEVELOPER_BYPASS_LOGIN_GUARD` = `true`, autentificați-vă, apoi ștergeți variabila sau puneți `false`.

Migrările se aplică separat, înainte de deploy, dacă versiunea nouă depinde de ele. Domeniile și rutele Workerului se configurează pentru fiecare mediu când sunt stabilite. Revenire: din consola Workerului (Deployments → Rollback) (migrările nu se anulează automat).

## Decizii deschise

1. **Conturi fără e-mail și telefon** (create manual): se identifică prin ID cont sau nume vizual; fluxul de creare și de comunicare a parolei inițiale rămâne de stabilit.
2. **Protecție suplimentară la autentificare**: blocarea după încercări eșuate există; pentru atacuri distribuite se pot adăuga Turnstile și o regulă de rate limiting Cloudflare pe `/api/auth/login`. Limitele proprii ale Supabase Auth văd adresele Workerului, nu ale utilizatorilor.
3. **Calendarul ortodox**: calendar.patriarhia.ro nu oferă un API public documentat; trebuie verificați termenii de utilizare înainte de preluarea automată. Alternativ: import manual periodic.
4. **Import din fotografie**: Workers AI (model vizual) propune structura, utilizatorul confirmă; de stabilit modelul și limitele de cost.
5. **Lista preoților pentru spovedanie**: propunere: preoții sunt utilizatori cu rol `preot` și un marcaj „spovedește”, nu nume fixe în cod.
6. **Domenii și medii**: domeniile pentru staging și producție, contul Cloudflare și responsabilul de aprobare.
7. **Unicitatea numelui vizual**: fiind identificator de autentificare, numele vizual este unic (fără diferență de majuscule).
8. **Google/Facebook**: necesită legarea identității OAuth de un profil existent (doar conturi invitate); de proiectat în adaptor.