# SKILLS.md – rețete de lucru pentru agenți AI

Proceduri pas cu pas pentru sarcinile recurente. Regulile generale sunt în [AGENTS.md](AGENTS.md); aici este „cum”.

## 1. Adăugarea unei funcții (privilegiu)

1. Alege cheia `sectiune.actiune` (litere mici, cifre, `_`), de ex. `avizier.comentarii_moderare`.
2. Alege categoria:
   - `baza` – orice utilizator activ;
   - `moderare` – acordată explicit; implicită pentru administratori; delegabilă de administratori enoriașilor;
   - `administrare` – implicită pentru administratori; acordată explicit doar de developer;
   - `dezvoltare` – exclusiv developer.
3. Adaugă intrarea în [src/lib/permissions/catalog.ts](src/lib/permissions/catalog.ts) cu `status: 'planificat'`.
4. Creează migrarea: `npx supabase migration new adauga_functie_<cheie>` și scrie `insert into public.app_functions (key, kind) values ('<cheie>', '<categorie>');`.
5. Documentează în [docs/permisiuni/functii.md](docs/permisiuni/functii.md) (tabelul categoriei) și în fiecare fișier de rol care o primește. Prima coloană a tabelelor trebuie să fie cheia între backticks – testul o caută acolo.
6. Rulează `npm test`. După implementarea completă, schimbă starea în `activ` în catalog și în documentație.

## 2. Adăugarea unei secțiuni (pagini) protejate

1. Asigură-te că există funcția (rețeta 1).
2. Adaugă secțiunea în `SECTIONS` din [src/lib/permissions/routes.ts](src/lib/permissions/routes.ts) (`hidden: true` pentru pagini care trebuie să răspundă cu 404).
3. Creează pagina în `src/pages/` folosind `AppLayout`. Middleware-ul verifică funcția; pagina nu trebuie să repete verificarea, dar datele se citesc doar prin `Astro.locals.supabase` (RLS).
4. Tratează stările: încărcare/gol/eroare/succes. Verifică ambele teme și lățimi de mobil (≈375 px) și desktop.
5. Adaugă un test în `tests/routes.test.ts` pentru noua rută.

## 3. Modificarea schemei bazei de date

1. `npx supabase migration new <descriere_scurta>`; nu edita migrări deja aplicate pe staging sau producție.
2. Pentru tabelele noi: `enable row level security`, `revoke all ... from anon, authenticated`, apoi `grant` minim și politici care folosesc `(select public.current_profile_id())` (niciodată `auth.uid()` direct) și `public.has_function('<cheie>')`.
3. Scrierile clienților se fac prin funcții `security definer` cu `set search_path = ''`, care verifică actorul și ridică `42501` (neautorizat) sau `22023` (cerere invalidă). Revocă `execute` de la `public, anon` și acordă doar rolului necesar.
4. Testează în `tests/db/` cu harness-ul PGlite (`createTestDatabase`, `createUser`, `asUser`): acces anonim, enoriaș, moderator, administrator, developer; cazuri-limită și refuzuri.
5. Notă: PGlite simulează doar minimal schema `auth`; comportamentul real trebuie confirmat pe staging.
6. Coloanele cu date personale stochează text cifrat (`pd1.…`): fără `check`-uri pe conținut, fără indexuri pe valoare și fără `order by` pe ele; pentru căutare/unicitate adaugă o coloană `<camp>_lookup` (HMAC, `^[0-9a-f]{64}$`) cu index unic. În teste folosește `seal()` și `lookup()` din `tests/db/harness.ts`.

### Câmp nou cu date personale

1. Adaugă câmpul în `PersonalField` (și în `LookupField`, dacă se caută după el) din [src/lib/personal-data/cipher.ts](src/lib/personal-data/cipher.ts); stabilește normalizarea în `normalizeForLookup`.
2. În endpoint: validează valoarea în clar, apoi `locals.personalData.seal(...)` / `sealWithLookup(...)`; fără cheie răspunde cu `personalDataUnavailableResponse()`.
3. În RPC: validează cu `public.is_sealed_pair` și compară doar indexul.
4. La afișare: `reveal`/`revealRows` (sortarea se face în Worker). Include câmpul în `public.personal_data_export` și decriptează-l în `/api/cont/export`.

## 4. Endpoint care modifică date

1. Fișier în `src/pages/api/...` cu `export const POST: APIRoute`.
2. `if (!isSameOrigin(request, url)) return jsonResponse(..., 403)`.
3. Validează strict fiecare câmp (tip, lungime, format; `isUuid` pentru ID-uri).
4. Apelează RPC-ul cu `locals.supabase`; la eroare întoarce `rpcErrorResponse(error)` (fără detalii interne în răspuns sau loguri).
5. Dacă ruta nu este sub un prefix deja protejat, adaug-o în `SECTIONS`.

## 5. Aplicarea migrărilor (doar la cerere explicită)

1. Utilizatorul copiază `.env.supabase.<mediu>.example` în `.env.supabase.<mediu>` și completează referința și URL-ul copiat din Dashboard -> Connect (cu marcajul `[YOUR-DATABASE-PASSWORD]` lăsat în locul parolei).
2. `npm run db:preview:staging` → verifică lista migrărilor → `npm run db:push:staging`.
3. Testează aplicația pe staging.
4. Producție: doar după backup, verificarea staging și aprobarea explicită a utilizatorului: `npm run db:preview:production`, apoi `npm run db:push:production`.
5. Parola se tastează de utilizator direct în terminal; agentul nu o cere și nu o vede.

## 6. Integrarea unui serviciu extern

Servicii stabilite: Cloudinary (imagini), Cloudflare R2 (fișiere), Workers AI (ex. extragerea programului din fotografie), Brevo (e-mail, prin stratul `src/lib/email/`). Credențialele Cloudinary/R2/Brevo și setările OAuth se gestionează din consola developer și se criptează AES-GCM în DB folosind `APP_CONFIG_ENCRYPTION_KEY` din secretul Workerului. Pașii de înrolare pentru fiecare serviciu se adaugă în consola developer → **Ghiduri** ([src/components/developer/GuidesPanel.astro](src/components/developer/GuidesPanel.astro)).

1. Pentru credențiale de serviciu, folosește seiful din `src/lib/integrations/`; nu adăuga chei de furnizor în env schema sau în tabel în clar. `APP_CONFIG_ENCRYPTION_KEY` rămâne secret Cloudflare. Bindingurile Worker (R2, AI) necesare runtime-ului se declară separat în `wrangler.jsonc`.
2. Codul integrării stă în `src/lib/<serviciu>/`, cu tratarea erorilor, timeout și un mock pentru teste.
3. Actualizează CSP în `astro.config.mjs` doar pentru domeniile strict necesare.
4. Documentează în Readme: variabile, mediu, costuri/limite, comportament la indisponibilitate.
5. Ieșirea AI este o propunere: se validează structural și se salvează doar după confirmarea unui utilizator cu `program.editare`.

### Trimiterea unui e-mail nou (notificare, confirmare etc.)

1. Stabilește cu utilizatorul ce declanșează mesajul și cine îl primește; operația care îl declanșează (RPC) autorizează acțiunea.
2. Construiește conținutul cu `renderEmail` din [src/lib/email/templates.ts](src/lib/email/templates.ts): paragrafe în clar (sunt escapate) și, opțional, un link spre platformă. Fără date sensibile în e-mail.
3. Adresa destinatarului se decriptează pe server (`locals.personalData`), apoi `await locals.email.send({ to, ...mesaj, tags: ['<categorie>'] })`.
4. Tratează `EmailNotConfiguredError` și `EmailDeliveryError` (`retryable` pentru erori temporare) fără a bloca operația principală, dacă mesajul nu este esențial; nu loga adresa.
5. Testează cu un `EmailService` fals (vezi [tests/email.test.ts](tests/email.test.ts)).

## 7. Note de domeniu

- **Program liturgic săptămânal:** structură pe zile (dată, zi din săptămână, denumirea zilei/sărbătorii, marcaj de sărbătoare „roșie”, rânduri ora → slujbă/observație, ex. dezlegări). Modelul vizual: secțiunea „Programul liturgic al săptămânii” de pe site-ul parohiei și fotografia locală `diverse/program_sf_silvestru_model.jpg` (folderul `diverse/` nu este versionat; cere-o utilizatorului dacă lipsește). Sursa pentru sărbători: calendar.patriarhia.ro – verifică termenii de utilizare înainte de orice preluare automată și păstrează un cache local; nu depinde de disponibilitatea lui la afișare.
- **Programator spovedanie:** se alege întâi preotul dintre calendarele configurate de developer; calendarul afișează slujbele din program ca „schelet” gri, neselectabil; intervalele de spovedanie au un număr de locuri numerotate și nu se pot suprapune cu slujbele. Validarea suprapunerii se face în baza de date.
- **Confidențialitate:** numele enoriașilor programați nu sunt vizibile altor enoriași.

## 8. Verificarea interfeței

- Temă închisă (implicit) și deschisă: contrast suficient, focus vizibil, fără flash la încărcare.
- Navigare completă cu tastatura; etichete asociate câmpurilor; mesaje de eroare cu `role="alert"`.
- Lățimi 375 px, 768 px și ≥ 1280 px; texte lungi (nume de sărbători, nume de utilizatori).
- Formularele previn trimiterea dublă și funcționează și fără JavaScript acolo unde este posibil.
