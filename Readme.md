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
| Consola ascunsă `/admin/developer`, pe taburi: creare și administrare utilizatori (primul), privilegii, funcții, integrări | gata |
| Creare manuală de conturi și invitații prin e-mail (Brevo), lista utilizatorilor cu ștergere și jurnal al operațiilor | gata, netestată cu Brevo real |
| Modificarea datelor personale din profil (nume vizual, nume de familie, prenume, telefon, e-mail; parola curentă pentru identificatorii de autentificare) | gata, testat pe PGlite |
| Strat de e-mail independent de furnizor (`Astro.locals.email`), adaptor Brevo, șabloane comune, e-mail de test din consolă | gata, netestat cu Brevo real; notificările concrete (ce și când se trimite) rămân de stabilit |
| Tabul „Ghiduri” în consola developer (ordinea de lucru, Brevo, Cloudflare, Supabase, schimbarea furnizorului de e-mail) | gata |
| Configurări OAuth, Brevo, Cloudinary și R2 în panoul developer, secrete criptate în DB | gata; necesită cheia master Worker; conexiunile OAuth și foto rămân de integrat |
| Criptarea datelor personale (nume vizual, e-mail, telefon, nume de grupuri) în Worker, cu index HMAC pentru autentificare și unicitate | gata, testat pe PGlite; necesită `PERSONAL_DATA_ENCRYPTION_KEY` și criptarea datelor existente din consolă |
| Grupuri Familie și Social: acord al membrilor, cote și aprobări, conturi noi cu sau fără acces propriu, programare la spovedanie în numele membrilor | gata, testat pe PGlite |
| Pagina `/utilizatori` (utilizator nou și lista enoriașilor pentru cei cu acces acordat de developer) | gata |
| Drepturi GDPR: export JSON al datelor proprii, cerere și procesare a ștergerii contului, notă de informare | gata; textul Markdown este stocat în baza de date și editat din consola developer → „Date personale”; conținutul trebuie aprobat de Parohie |
| Avizier (structura paginii: anunțuri stânga, program liturgic dreapta) | doar structura |
| Abonamente (`/abonamente`, gestionare în `/abonamente/gestionare`): servicii cu abonare (ex. ziarul „Lumina”), cereri și confirmare, plăți înregistrate manual pe perioade, restanțe, livrare la domiciliu cu adresă criptată, e-mail la confirmare și reamintiri de plată | gata, testat pe PGlite; e-mailurile netestate cu Brevo real |
| Corespondență (`/corespondenta`): căsuța comună a parohiei (membri asignați de developer), căsuțe personale ale preoților (`nume@domeniu`, redirecționare opțională către o adresă privată și trimitere din ea cu destinatarul în subiect), mesagerie internă enoriaș ↔ preot/parohie fără furnizor extern, anunțuri către toți enoriașii, agendă, foldere, ciorne, șabloane; originalele .eml criptate (R2 prin binding, R2 cu cheie sau S3), redirecționare prin platformă sau directă, adaptor Cloudflare pentru Email Routing | gata, testat pe PGlite și cu servicii simulate; netestată cu Cloudflare Email Routing / API, R2, S3 și Brevo reale |
| Programator spovedanie: grilă săptămânală, sloturi individuale grupate sub sesiuni, rezervare atomică și ocupare live | gata; asignare de un singur duhovnic per enoriaș, schimbare din profil cu anularea rezervărilor viitoare la alți preoți; interval minim configurabil per preot (implicit 5 zile, poate fi dezactivat); gestionare în mod editare cu confirmare (sesiuni noi publicate la confirmare, anulări/înlocuiri de enoriași aplicate imediat pentru ocupare, un e-mail net per enoriaș la confirmare, notificare opțională de locuri noi trimisă în loturi), grilă 07:00–23:00 extensibilă până la 06:00 a doua zi, vedere extinsă, selecție pe telefon prin apăsare lungă, calendar lunar pe 3 luni (1 pe telefon); polling 2s cu locuri libere / 5s după o programare proprie / 60s când toate locurile vizibile sunt ocupate, cu pauză după 15s desktop sau 20s mobil fără activitate; sesiunile șterse păstrează programările ca inactive; pagina „Spovedanie Live” (`/spovedanie/live`, actualizare la 10s) pentru preot (prezență, înlocuiri, chemare) și enoriași (progres fără nume, estimarea rândului, anunț de întârziere/absență/sosire; ecran împărțit programare/program, rugăciuni înainte și după spovedanie ca pagini de carte glisabile, editabile în Markdown din consola developer → „Aspect și conținut”) |
| Cateheza copii (`/cateheza-copii`): înscrierea copiilor din familie/grupul social (sau personală) într-un dialog în doi pași, următoarea întâlnire pe fiecare program, notificări push la publicarea întâlnirilor către copil și grupul lui (cu renunțare pe membri); gestionare în `/cateheza-copii/gestionare` cu `cateheza_copii.gestionare` (doar de la developer) | gata, testat pe PGlite |
| Cateheza adulți, Formulare pomelnic | pagini de așteptare |
| Autentificare Google/Facebook | provider-ele se configurează și se afișează din DB; fluxul OAuth este planificat |
| Editor program liturgic (calendar ortodox, import din fotografie) | planificat |

Developerul creează, redenumește și șterge calendarele de spovedanie în consola developer → „Utilizatori și privilegii” → „Calendare de spovedanie” și le asociază explicit cu profilul unui preot activ. Numele noi sunt criptate; cele existente rămân compatibile până la redenumire. Ștergerea unui calendar, cu confirmare, elimină sesiunile, programările, prezențele și celelalte date asociate și dezleagă enoriașii asignați, fără a șterge conturile. Asocierile existente după numele vizual au fost preluate automat de migrarea de criptare; numele criptate nu mai pot fi comparate în SQL. Până la implementarea programului liturgic, blocajele de slujbă se introduc manual în fiecare calendar de spovedanie; nu există încă o sursă comună din care să fie sincronizate.

Un enoriaș este asignat unui singur duhovnic: asignarea se face la prima rezervare sau din profil și poate fi schimbată cu confirmare. Schimbarea anulează programările viitoare la ceilalți preoți. Fiecare preot configurează intervalul minim dintre programările enoriașilor asignați lui, între 1 și 365 de zile calendaristice (implicit 5), sau îl dezactivează („Condiții de eligibilitate”); schimbarea sau anularea unei programări eliberează intervalul respectiv.

Programul se modifică doar în modul editare, pornit explicit din `/spovedanie/gestionare` și păstrat în baza de date până la confirmare (se poate întrerupe și relua). Modificările care privesc locurile (anulare, înlocuire, ștergere, setări) se aplică imediat, ca disponibilitatea live a enoriașilor să nu permită conflicte; sesiunile noi și notificările așteaptă confirmarea. Notificările (modificări și locuri noi) intră într-o coadă golită de pagina gestionarului în loturi de câte 20 de e-mailuri; enoriașii fără e-mail sau fără acces propriu nu primesc notificarea.

În `/spovedanie`, numele apare pe locurile pe care utilizatorul le poate gestiona (proprii, ale membrilor reprezentați, toate pentru gestionar). Administratorii de familie/grup social aleg la rezervare „PERSONAL” sau un membru și pot schimba titularul; gestionarul programează, înlocuiește sau anulează direct din aceeași fereastră (confirmare și notificare imediată dacă nu are o editare deschisă).

Programările trecute rămân vizibile în `/spovedanie` și `/spovedanie/gestionare`, estompate (cu ✓/✗ pentru prezența consemnată în programator, cui vede numele). Doar developerul le poate corecta; în gestionare poate șterge separat o programare încheiată sau întreaga sesiune încheiată, cu rezervările și consemnările ei, fără a șterge conturile. Lângă „Spovedanie Live” și „Gestionează programul”, gestionarul are **Solicitări enoriași** (un panou lângă calendar – pe mobil deasupra lui – cu mesajele scurte trimise de enoriași din programator, criptate, cu legătură spre rândul din catalog și notificare push către preotul titular; numărul celor nerezolvate pulsează pe buton) și **Catalog spovedanii** (`/spovedanie/catalog`: pe perioadă, pe enoriaș – prezent, absent, nemarcate, ultima spovedanie și datele; ordonare după nume sau număr de spovedanii). Administratorul unei familii sau al unui grup social poate alege (în `/grupuri`) să primească și notificările push ale membrilor, inclusiv chemarea; în Spovedanie Live vede locurile membrilor și chemarea lor, pe care o poate confirma în locul membrului (`public.mark_represented_call_seen`). Chemarea confirmată rămâne vizibilă (marcată „confirmată”) pentru ceilalți destinatari până când fiecare o ascunde pentru contul său (`public.hide_confession_call`); cine confirmă o ascunde doar pentru sine. Sub calendar, butonul de notificări le activează sau le dezactivează în browserul curent. În Spovedanie Live, preotul alege enoriașul cu sugestii în timp ce tastează și poate chema și înlocuitorii cu cont; paginile de rugăciuni se schimbă prin glisare oriunde pe ecran, arată „Pagina x / n” și țin minte locul unde s-a rămas.

Lista completă a funcțiilor și a stării lor: [docs/permisiuni/functii.md](docs/permisiuni/functii.md).

## Arhitectură

- **Astro 7** cu randare pe server (`output: 'server'`) și adaptorul **@astrojs/cloudflare**, rulat pe **Cloudflare Workers**. Sesiunile Astro (KV) și Cloudflare Images nu sunt activate. Punctul de intrare al Workerului este [src/worker.ts](src/worker.ts): aplicația Astro (`fetch`), recepția e-mailurilor (`email`) și sarcinile programate ale corespondenței (`scheduled`, la 5 minute).
- **Supabase**: PostgreSQL + Auth. Sesiunea este ținută în cookie-uri `httpOnly` prin `@supabase/ssr`. Regulile de acces stau în baza de date (RLS și funcții `security definer`).
- **Strat de autentificare** ([src/lib/auth/](src/lib/auth/provider.ts)): aplicația folosește doar interfața `AuthProvider`; implementarea curentă este [supabase-provider.ts](src/lib/auth/supabase-provider.ts). Pentru migrarea pe alt furnizor se înlocuiesc adaptorul și funcția SQL `public.current_profile_id()`.
- **Middleware** ([src/middleware.ts](src/middleware.ts)): validează sesiunea, încarcă profilul (`my_profile()`) și funcțiile utilizatorului (`my_functions()`), protejează rutele și adaugă antete de securitate. Orice rută este privată, cu excepția `/` (autentificare) și `/api/auth/login`.
- **Securitate**: CSP generat de Astro (hash-uri pentru scripturi/stiluri), verificare de origine pentru formulare și endpointuri, `X-Frame-Options: DENY`, `noindex` în toate mediile.
- **Integrări**: configurațiile OAuth, Cloudinary și R2 (foto) sunt gestionate în consola developer → **Integrări**, iar cele ale corespondenței (furnizorul de trimitere, DNS / Email Routing, stocarea .eml) în tabul **Corespondență**; toate sunt criptate AES-GCM în Supabase. `APP_CONFIG_ENCRYPTION_KEY` rămâne un secret Cloudflare separat pentru fiecare mediu. OAuth-ul și adaptorul de upload foto nu sunt încă implementate; configurarea lor nu activează singură aceste fluxuri.
- **E-mail** ([src/lib/email/](src/lib/email/service.ts)): toate e-mailurile (invitații, notificări, alte comunicări) se trimit prin `Astro.locals.email` (`EmailService`), cu șabloanele comune din [templates.ts](src/lib/email/templates.ts). Furnizorul este un adaptor al interfeței `EmailProvider` ([provider.ts](src/lib/email/provider.ts)): Brevo ([brevo.ts](src/lib/email/brevo.ts)) sau Cloudflare Email Service ([cloudflare.ts](src/lib/email/cloudflare.ts), bindingul opțional `MAIL_SEND`). Mesajul poate avea expeditorul căsuței, atașamente și antete de conversație. Un singur furnizor `email.*` este activ (activarea unuia îl oprește pe celălalt), citit pe server (`public.active_email_integration`, doar cu cheia secretă): trimiterea este o acțiune a platformei, autorizată de operația care o declanșează. Butonul „Testează” verifică cheia fără trimitere (Brevo: `GET /v3/account`) și afișează răspunsul furnizorului cu indicații (cheie SMTP în loc de cheie API, IP-uri autorizate, expeditor nevalidat). Pașii pentru alt furnizor sunt în consola developer → **Ghiduri**.
- **Corespondență** ([src/lib/mail/](src/lib/mail/service.ts)): originalul fiecărui mesaj (.eml) se păstrează în stocarea de obiecte prin interfața `MailObjectStore` ([storage.ts](src/lib/mail/storage.ts)), criptat în Worker cu `MAIL_ENCRYPTION_KEY` (AES-256-GCM, cheia obiectului ca date asociate, [cipher.ts](src/lib/mail/cipher.ts)). Adaptoarele de stocare ([runtime.ts](src/lib/mail/runtime.ts), `MAIL_STORAGE_ADAPTERS`): R2 prin bindingul `MAIL_STORAGE`, R2 cu cheie de acces și orice stocare compatibilă S3 ([s3.ts](src/lib/mail/s3.ts), semnătură AWS V4 fără dependențe); se configurează și se activează separat, unul fiind principal (mesajele noi), iar celelalte active rămân pentru citirea și ștergerea mesajelor vechi. Baza de date ține doar indexul și metadatele (subiect, interlocutor, etichete), criptate cu `PERSONAL_DATA_ENCRYPTION_KEY`. Recepția este independentă de furnizor ([inbound.ts](src/lib/mail/inbound.ts)); adaptorul actual este Cloudflare Email Routing ([cloudflare-inbound.ts](src/lib/mail/cloudflare-inbound.ts)), iar adaptorul opțional de DNS / rutare ([cloudflare-routing.ts](src/lib/mail/cloudflare-routing.ts)) verifică Email Routing, setează regula catch-all către Worker și înregistrează destinațiile pentru redirecționarea directă. Parsarea MIME folosește `postal-mime` (singura dependență nouă); HTML-ul primit nu se afișează niciodată activ, ci ca text.
- **Aplicație instalabilă (PWA)**: [public/manifest.webmanifest](public/manifest.webmanifest) („Sf. Silvestru”, pornire în `/avizier`), iconițe în `public/icons/` generate din masca logo-ului cu `node scripts/generate-icons.mjs` (iconița instalată este auriu pe fundal închis, plus variantă `maskable` și `monochrome` pentru iconițele tematice Android; favicon-ul din browser urmează tema sistemului). Service workerul [public/sw.js](public/sw.js) păstrează offline doar resursele statice (`/_astro/*` cu hash, iconițe, [pagina offline](public/offline.html)); paginile autentificate și API-ul nu ajung niciodată în cache. După autentificare se deschide pagina de introducere `/bun-venit` (accesibilă oricând din logo), cu descrierea și textul de instalare editabile în Markdown din consola developer → „Aspect și conținut”, butonul de instalare și instrucțiuni pentru iOS, Android și calculator. După acceptarea dialogului de instalare se afișează pașii de deschidere a aplicației și activare a notificărilor; se poate reveni la browser. Sesiunea rămâne activă (cookie-uri `@supabase/ssr` de 400 de zile, reîmprospătate automat). Pe iOS aplicația instalată are cookie-uri separate de Safari, deci cere o autentificare după instalare.
- **Notificări push** ([src/lib/push/](src/lib/push/webpush.ts)): Web Push fără dependențe (criptare RFC 8291, VAPID RFC 8292, verificat cu vectorul de test din RFC), prin `Astro.locals.push`. Abonamentul dispozitivului (activat din `/bun-venit`) se criptează ca dată personală (`push_subscription`, index `push_endpoint`) și se acceptă doar pentru serviciile de push ale browserelor. Mesajele intră în coada `push_outbox` din același pas cu acțiunea care le produce (chemarea din Spovedanie Live, notificările de programare, anunțul locurilor noi și publicarea întâlnirilor de cateheză) și sunt trimise imediat, din sesiunea celui care a acționat (fără cheia secretă). Textul este mereu neutru („Aveți o notificare nouă.”); chemările mai vechi de 10 minute nu se mai trimit, iar abonamentele expirate (404/410) se șterg.
- **Actualizări live** ([src/lib/realtime/token.ts](src/lib/realtime/token.ts), [src/lib/client/realtime.ts](src/lib/client/realtime.ts), `@supabase/realtime-js`): orice modificare a programului unui preot (sesiuni, programări, consemnări și anunțuri din Live) trimite din baza de date un semnal fără date (`realtime.send`, un singur semnal pe tranzacție) pe canalul privat `spovedanie:<preot>`; `/spovedanie` și `/spovedanie/live` recitesc atunci datele prin API-ul platformei, iar citirea periodică rămâne doar ca plasă de siguranță (sau ca soluție completă când Realtime nu este configurat). Ascultarea cere un token de 10 minute emis de Worker (`POST /api/spovedanie/realtime`, doar pentru preoții vizibili utilizatorului), cu rolul `anon` (fără acces la tabele, ca și cheia publică) și lista canalelor permise, verificată de politica RLS de pe `realtime.messages` (`public.realtime_topic_allowed`). Sesiunea utilizatorului rămâne în cookie-uri `httpOnly`; conexiunea se închide după un minut cu pagina în fundal (30 de minute pentru preoți/gestionari). Fără conexiune live (Supabase indisponibil sau limita de 200 de conexiuni simultane atinsă), paginile trec automat la citirea din Worker la 2 secunde, iar după un minut de inactivitate (30 de minute pentru preoți) se estompează și opresc citirea până la prima atingere. Cu conexiunea live activă, în `/spovedanie` după un minut fără interacțiune se oprește doar raportarea prezenței („Enoriași activi”); estomparea și în acest caz este un comutator din consola developer (Funcții platformă → Componente vizuale, `spovedanie.estompare_inactivitate`), implicit oprit.
- **Blocarea aplicației instalate** ([src/lib/auth/app-lock.ts](src/lib/auth/app-lock.ts), [webauthn.ts](src/lib/auth/webauthn.ts), `@simplewebauthn/server` și `@simplewebauthn/browser`): la prima deschidere ca aplicație, utilizatorul activează deblocarea cu amprenta, fața sau codul telefonului (WebAuthn, autentificator de platformă, verificarea utilizatorului obligatorie); dacă telefonul nu are blocare de ecran, se cere autentificarea la fiecare deschidere. Modul ales este un cookie semnat legat de profil (`blocare`), iar deblocarea un cookie de 5 minute reînnoit la fiecare cerere (`deblocat`); după 30 de secunde în fundal pagina cere din nou deblocarea. Middleware-ul aplică regula pe server pentru orice browser care are cookie-ul de blocare (pe Android și în Chrome, care împarte cookie-urile cu aplicația). Cheile publice WebAuthn sunt în `app_lock_credentials` (cel mult 10 pe cont).
- **Date personale** ([src/lib/personal-data/cipher.ts](src/lib/personal-data/cipher.ts)): stratul `PersonalDataCipher` criptează în Worker numele vizual, numele de familie și prenumele, e-mailul, telefonul, numele grupurilor, adresele de livrare ale abonamentelor și numele coordonatorilor de cateheză (AES-256-GCM, IV aleator, câmpul ca date asociate, format `pd1.<iv>.<text cifrat>`) și calculează indexuri HMAC-SHA-256 (`*_lookup`) pentru autentificare și unicitate. Cheile sunt derivate HKDF din secretul `PERSONAL_DATA_ENCRYPTION_KEY`; baza de date nu le primește. Funcțiile SQL refuză valorile necriptate (`public.is_sealed_pair`). Paginile decriptează cu `reveal`/`revealRows`; o cheie lipsă sau greșită afișează „[date indisponibile]”, fără erori. Înlocuirea cu un KMS se face doar în acest modul.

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
- Identificatori acceptați la autentificare: ID cont, nume vizual (unic), telefon sau e-mail (ambele opționale, stocate în profil). Numele, e-mailul și telefonul se caută după indexul HMAC, deci valoarea în clar nu ajunge în baza de date; fără `PERSONAL_DATA_ENCRYPTION_KEY` funcționează doar autentificarea cu ID-ul contului.
- Supabase Auth cere e-mail sau telefon pentru fiecare cont. Adaptorul creează în fundal un cont tehnic cu același ID ca profilul și e-mailul tehnic `<id-profil>@auth.invalid` (domeniu rezervat, care nu primește mesaje). Nu este afișat și nu se folosește în afara adaptorului.
- **Blocare după încercări eșuate** (similar fail2ban): 5 eșecuri în 10 minute de pe aceeași conexiune → blocare 10 minute. Conexiunea este identificată printr-un HMAC al adresei IP (IPv6 grupat pe /64), cu o cheie derivată din `PERSONAL_DATA_ENCRYPTION_KEY` (fără cheie: SHA-256 simplu); adresa nu se stochează, iar rândurile se șterg după o zi. Valorile sunt în `LOGIN_GUARD` din [src/lib/auth/login.ts](src/lib/auth/login.ts). Un login reușit resetează contorul.

### Crearea și administrarea utilizatorilor

Din consola developer, primul tab, **Creare și administrare utilizatori** (`/admin/developer`, `?tab=creare`), și din pagina `/utilizatori`, pentru cine are `utilizatori.creare_manuala` sau `utilizatori.invitare`. Formularul are numele vizual, numele de familie, prenumele, telefonul, e-mailul, rolul de bază și parola inițială. Bifa **Fără acces propriu, trebuie atașat unui grup** creează un profil fără cont tehnic; acesta apare la orfani în `/grupuri/gestionare` până este adăugat într-un grup.

- **Cu e-mail** (`utilizatori.invitare`): adresa este suficientă. Contul primește imediat ID-ul unic (profil inactiv, `enrollment_pending`), iar invitația se pregătește în lista de sub formular. Câmpul parolei se dezactivează automat când se completează e-mailul.
- **Fără e-mail** (`utilizatori.creare_manuala`): numele vizual și parola inițială sunt obligatorii (buton de generare), dacă nu se bifează crearea fără acces. ID-ul și parola se afișează o singură dată, pentru a fi comunicate personal.
- **Excepție explicită** (bifă, apare doar cu e-mail): contul se creează activ, cu e-mail și parolă inițială. „Trimite invitația” din listă trimite numele de utilizator, ID-ul și mențiunea că există un cont, iar parola inițială se află de la reprezentanții parohiei; linkul duce la pagina de autentificare. Parola nu se trimite niciodată prin e-mail. Fără `utilizatori.invitare`, un cont cu e-mail se poate crea doar așa.

**Lista utilizatorilor** cuprinde toți utilizatorii, în afară de developeri (cele mai recente 500 de conturi), cu ID-ul contului, numele (de familie și prenumele), numele vizual, e-mailul și starea invitației: netrimisă, „N zile până expiră”, expirată, acceptată, cont cu parolă (trimisă/netrimisă/fără e-mail) sau fără acces propriu. Pe fiecare rând: **Trimite/Retrimite invitația** (link nou `/invitatie?token=…`, valabil 7 zile, de unică folosință; retrimiterea îl invalidează pe cel vechi; în baza de date se păstrează doar hash-ul tokenului), **Suspendă/Reactivează** (contul suspendat nu se autentifică și nu poate accepta invitația) și **Șterge** (contul și datele asociate, definitiv). Oricine are una dintre cele două funcții vede lista și gestionează enoriașii; developerul gestionează orice cont non-developer. Nimeni nu își gestionează propriul cont din listă.

**Înregistrarea prin invitație** este validă doar cu numele vizual, numele de familie și prenumele completate (precompletate, dacă au fost introduse la creare, și modificabile); telefonul este opțional, iar parola se alege atunci. Profilul rezervat devine activ și autentificat automat. ID-urile nu se refolosesc. Dacă trimiterea e-mailului eșuează, invitația nouă este anulată.

**Jurnalul** (`public.user_admin_log`) consemnează crearea, înrolarea, trimiterea invitațiilor, acceptarea, modificarea datelor, suspendarea, reactivarea, ștergerea și ștergerea făcută de utilizator, cu ID-urile contului care a făcut operația și ale contului vizat. Ultimele 500 de operații se afișează developerului, care le poate filtra și șterge. După ștergerea unui cont rămân în jurnal doar ID-urile.

Regulile sunt aplicate în baza de date (`public.create_profile`, `public.create_enrollment`, `public.managed_users_list`, `public.send_enrollment_invitation`, `public.account_notice_target`, `public.set_account_suspended`, `public.delete_managed_account`, `public.user_admin_log_list`); rolul de preot poate fi ales doar de developer.

**Datele personale din profil**: fiecare utilizator își modifică numele vizual, numele de familie, prenumele, telefonul și e-mailul (`/profil` → „Modifică datele personale”). Numele vizual, e-mailul și telefonul sunt identificatori de autentificare: schimbarea lor cere parola curentă, verificată de server, și se scrie cu cheia secretă (`public.update_profile_identity`, doar `service_role`); celelalte modificări trec prin sesiunea utilizatorului (`public.update_my_personal_data`, care refuză schimbarea identificatorilor). Numele developerului principal rămâne cel din `DEVELOPER_USERNAME`.

Invitațiile folosite, anulate sau expirate se șterg după 30 de zile. Invitațiile trimise înainte de înrolarea în doi pași apar în listă fără ID și pot fi acceptate sau anulate până la expirare.

### Familie și grupuri sociale

Pagina `/grupuri` pentru enoriași și administratori de grup; pagina `/grupuri/gestionare` este disponibilă preoților sau enoriașilor cărora developerul le-a acordat explicit `grupuri.gestionare`. Regulile sunt în [supabase/migrations/20261206140000_grupuri_gestionare_si_cereri.sql](supabase/migrations/20261206140000_grupuri_gestionare_si_cereri.sql).

| | Familie | Grup social |
| --- | --- | --- |
| Cine îl creează | enoriaș cu `familie.administrare` (de la developer), direct; orice enoriaș sau preot prin cerere; managerul din `/grupuri/gestionare` | enoriaș sau preot prin cerere (`grupuri_sociale.solicitare`); managerul din `/grupuri/gestionare` |
| Aprobare grup | cererile se aprobă de utilizatorii cu `grupuri.gestionare`; o cerere respinsă șterge grupul | la fel |
| Enoriaș existent adăugat de administratorul grupului (după ID, e-mail, nume vizual exact sau telefon) | cere acordul lui din `/grupuri` | la fel |
| Membru nou | cerere din pagina grupului; administratorul o aprobă și poate trimite invitația dacă există e-mail | la fel |
| Apartenență | o singură familie pe persoană | un singur grup social pe persoană |

Un grup poate avea mai mulți administratori; orice administrator poate adăuga și scoate membri și poate delega administrarea. Grupul este șters când rămâne fără administratori, iar conturile fără acces propriu rămân pe lista orfanilor. Conturile cu acces acceptă invitația în profil; proprietarul contului decide separat ce administratori îl pot programa la spovedanie. Membrii fără acces pot fi programați de toți administratorii când delegarea este activă. Pagina globală are trei coloane (Familii, Enoriași, Grupuri sociale), căutare, drag-and-drop, status de activare și panoul **Cereri și atenționări** (familii și grupuri noi, membri noi, orfani – fiecare pe card separat). Membrii adăugați de manager intră direct; managerul este avertizat înainte de mutarea cuiva care e deja într-un grup de același tip. O cerere de grup respinsă șterge grupul.

### Abonamente

Pagina `/abonamente` (meniul „Abonamente”, `abonamente.vizualizare`) și pagina de gestionare `/abonamente/gestionare` (`abonamente.gestionare`, implicită pentru administratori, acordabilă unui preot sau voluntar), legată din prima. Regulile sunt în [supabase/migrations/20261201150000_abonamente.sql](supabase/migrations/20261201150000_abonamente.sql).

- **Servicii:** nume, descriere, perioadă de plată (lunar, trimestrial, semestrial, anual), preț pe perioadă pentru un exemplar, livrare la domiciliu permisă sau nu, activ/inactiv (inactivul nu mai primește abonări noi). Perioada nu se mai poate schimba după prima abonare.
- **Abonare:** enoriașul cere abonarea (exemplare, ridicare de la biserică sau livrare la domiciliu), iar gestionarul o confirmă, alegând luna de început (cel mult 36 de luni în urmă, pentru evidența abonamentelor existente) sau o respinge. Gestionarul poate abona și direct, după ID-ul contului. Un abonament este per cont; o persoană are cel mult o cerere sau un abonament activ la același serviciu.
- **Plăți:** se înregistrează manual (număr de perioade, sumă încasată, numerar/transfer/altă modalitate, data plății) și acoperă perioade consecutive de la începutul abonamentului. Se poate anula doar ultima plată. Restanța este numărul de perioade începute și neplătite × prețul **curent** × exemplarele **curente** (o schimbare de preț se aplică și restanțelor).
- **Încheiere:** de la prima zi a unei luni (cel târziu luna viitoare); perioadele începute până atunci rămân de plată, iar adresa de livrare se șterge.
- **E-mailuri** (prin `Astro.locals.email`, fără nume de serviciu sau sume, doar cu link spre platformă): la confirmarea abonamentului și, la apăsarea butonului „Trimite reamintirile”, către abonații cu restanță care au e-mail (cel mult o dată la 7 zile pe abonament, maximum 40 de mesaje pe apăsare). Eșecul trimiterii nu anulează operația.

### Corespondență

Pagina `/corespondenta` (`corespondenta.mesaje`, funcție de bază); configurarea în consola developer → **Corespondență** (`dezvoltator.corespondenta`). Regulile sunt în [supabase/migrations/20261201160000_corespondenta.sql](supabase/migrations/20261201160000_corespondenta.sql), [20261202100000_adaptoare_corespondenta.sql](supabase/migrations/20261202100000_adaptoare_corespondenta.sql) (adaptoare, redirecționările căsuței comune) și [20261205140000_registru_redirectionari.sql](supabase/migrations/20261205140000_registru_redirectionari.sql) (registrul adreselor, adresa aleasă de preot). Interfața păstrează aspectul căsuței din proiectul-model (antet cu Compune/agendă/actualizare, selector de folder, căutare, acțiuni în lot, tabel cu derulare proprie, dialoguri pentru mesaj, previzualizare, compunere, folder și agendă), adaptat temelor platformei.

| Căsuță | Cine o vede | Ce poate |
| --- | --- | --- |
| Comună a parohiei (ex. `contact@domeniu`) | membrii asignați de developer | primire externă și internă, trimitere internă, externă sau ambele, agendă, anunțuri (cu `corespondenta.anunturi`); cel mult 10 adrese de redirecționare, gestionate de developer și de membri |
| Personală a unui preot (ex. `ioan.popescu@domeniu`) | titularul și membrii asignați | la fel; o singură adresă privată de redirecționare, aleasă de titular; adresa căsuței o alege preotul o singură dată în `/corespondenta` (sau o creează developerul), apoi o poate modifica doar developerul |
| Internă (automată, fără adresă) | titularul | scrie oricărui preot cu căsuță personală sau parohiei; primește răspunsuri și anunțuri |

- **Mesaje interne**: nu trec prin furnizorul de e-mail. Se generează totuși un .eml (același obiect criptat pentru copia expeditorului și a destinatarului). Când preotul scrie unui cont (după ID), livrarea implicită este în platformă și prin e-mail (dacă profilul are adresă); poate alege doar în platformă sau doar prin e-mail.
- **Recepție externă**: Cloudflare Email Routing trimite mesajul Workerului (`email()`), prin reguli „adresă → Worker” create de platformă (adaptorul Cloudflare) sau prin catch-all. Fiecare adresă a domeniului (căsuțele parohiei și ale preoților, adresa platformei) primește implicit și poate fi oprită din consola developer (regula ei se șterge, iar platforma o respinge chiar dacă ajunge prin catch-all). Destinatarul se găsește după indexul HMAC al adresei, mesajul se deduplică după hash, se criptează și se salvează în stocarea principală înainte de indexare. Expeditorii blocați în agendă sunt respinși, cei marcați spam ajung în Șterse și nu se redirecționează. Dacă arhivarea eșuează, mesajul ajunge totuși la adresele de redirecționare.
- **Redirecționare** (Gmail, Yahoo etc.), doar către adresele active din registrul consolei developer (confirmate de developer sau preluate din verificările Cloudflare și nedezactivate; dezactivarea developerului este prioritară și rămâne valabilă pentru adresă chiar dacă titularul o elimină și o adaugă din nou). Implicit **prin platformă**: o copie pleacă prin furnizorul de trimitere de la adresa de redirecționare (implicit `platforma@domeniu`), niciodată de la adresa la care scriu enoriașii, cu subiectul `[adresa-expeditorului] Subiect`; mesajele venite din propriul domeniu nu se redirecționează (evită buclele), iar cele peste 25 MiB rămân doar în platformă (sau sunt refuzate, dacă stocarea lipsește). Opțional **directă** prin Cloudflare (`message.forward`, expeditorul original se păstrează, doar destinații verificate în Email Routing). Adresele căsuței comune sunt unice și diferite de adresele personale ale preoților (redirecționare sau profil).
- **Trimitere din adresa privată**: din adresa confirmată se scrie (sau se răspunde cu „Reply” la copie) la adresa de redirecționare, cu destinatarul la începutul subiectului: `[100023]` (cont, intern și extern), `[100023 intern]` sau `[adresa@exemplu.ro]`. Mesajul pleacă de la `numepreot@domeniu` (adresa privată a preotului) sau de la adresa căsuței comune (adresele ei de redirecționare, fără utilizator asociat – limitele se aplică pe căsuță) și apare în Trimise. Se acceptă doar cu DMARC trecut; mesajele de la alte adrese sunt ignorate (acceptate fără procesare, fără răspuns către expeditor).
- **Anunțuri** („Toți enoriașii”): o copie în căsuța internă a fiecărui utilizator activ (același obiect) și, opțional, e-mailuri separate trimise în fundal de Cron Trigger (câte 40 la 5 minute). Maximum 5 anunțuri pe zi pe expeditor.
- **Limite**: 20 de mesaje externe și 60 interne pe oră pe utilizator; compunere cu cel mult 20 de atașamente și 20 MB; 30 de foldere personale și 200 de ciorne pe căsuță. Starea „Acceptat de furnizor” nu confirmă primirea; „De verificat” (fără răspuns de la furnizor) nu se retrimite automat.
- **Ștergere**: ștergerea obișnuită mută în Șterse; ștergerea definitivă elimină rândul, iar originalul se șterge din toate adaptoarele de stocare active la următoarea rulare programată, când nu mai este referit de altă copie. Atașamentele se previzualizează local (imagini, text, audio/video); celelalte se descarcă.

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
| `PERSONAL_DATA_ENCRYPTION_KEY` | da | generată cu `openssl rand -base64 32`; Cloudflare → Worker → Settings → Variables and Secrets (**Secret**) | cheie master (separată de cea a integrărilor) pentru criptarea datelor personale, indexurile HMAC și cheia de blocare la autentificare; diferită pe fiecare mediu, stabilă, cu backup securizat separat |
| `MAIL_ENCRYPTION_KEY` | da pentru corespondență | generată cu `openssl rand -base64 32`; Cloudflare → Worker → Settings → Variables and Secrets (**Secret**) | cheie separată pentru criptarea fișierelor .eml în stocare; diferită pe fiecare mediu, stabilă, cu backup securizat separat (pierderea ei face mesajele arhivate imposibil de citit) |
| `DEVELOPER_USERNAME` | da, pentru acces developer | ales de voi | numele de autentificare și numele vizual al developerului |
| `DEVELOPER_PASSWORD` | da, pentru acces developer | alesă de voi (≥ 12 caractere, litere și cifre) | parola developerului |
| `DEVELOPER_BYPASS_LOGIN_GUARD` | nu (implicit `false`) | — | `true` doar temporar, pentru deblocarea developerului |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | da pentru notificări push | `npm run keys:generate` (afișate doar în terminal); Cloudflare → Worker → Settings → Variables and Secrets (**Secret**) | perechea VAPID cu care Workerul semnează notificările; schimbarea ei reabonează automat dispozitivele la următoarea deschidere |
| `VAPID_SUBJECT` | da pentru notificări push | `mailto:` cu adresa de contact a parohiei | contactul transmis serviciilor de push (Google, Apple, Mozilla, Microsoft) |
| `APP_LOCK_KEY` | da pentru blocarea aplicației | `npm run keys:generate`; **Secret** | semnează cookie-urile de blocare/deblocare (minim 32 de caractere); schimbarea ei cere alegerea din nou a modului de blocare pe fiecare dispozitiv |
| `REALTIME_JWT_KEY` | nu (fără ea: citire periodică) | `npm run keys:realtime` (JWK ES256 cu `kid`), importată în Supabase → Project Settings → JWT Keys ca cheie suplimentară (standby, nu curentă); alternativ secretul JWT vechi (HS256) al proiectului; **Secret** | semnează tokenurile de 10 minute cu care paginile ascultă canalele live |

Credențialele serviciilor se introduc în consola developer → **Integrări** (cele ale corespondenței: tabul **Corespondență**) și se stochează criptat cu AES-GCM în Supabase. Secretele salvate nu pot fi citite înapoi din interfață; se pot înlocui sau șterge. Păstrați cheia master stabilă și faceți-i backup securizat separat; schimbarea ei fără recriptarea valorilor existente face acele configurări imposibil de decriptat. Fără cheia master, integrarea se oprește în siguranță. OAuth, Cloudinary și R2 au configurări pregătite în panou, dar fluxul OAuth și upload-ul foto trebuie implementate separat înainte de activare operațională.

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

Nu există seed-uri automate. Fișierele SQL locale stau în `seeds/` (ignorat de Git) și se rulează doar explicit; un runner dedicat va fi adăugat când va fi nevoie. Un seed nu poate insera date personale în clar: numele, e-mailul și telefonul trebuie criptate de Worker (sau inserate în clar și criptate apoi din consolă, tabul „Date personale”).

### Trecerea la datele personale criptate

Migrarea [20261201100000_criptare_date_personale.sql](supabase/migrations/20261201100000_criptare_date_personale.sql) nu poate cripta datele existente (cheia nu ajunge în baza de date). Ordinea pe fiecare mediu:

1. setați secretul `PERSONAL_DATA_ENCRYPTION_KEY` în Worker (și în `.dev.vars` local);
2. aplicați migrările, apoi faceți deploy;
3. autentificați-vă ca developer (profilul developer se recriptează automat) și rulați consola developer → **Date personale** → „Criptează datele existente”.

Între pașii 2 și 3 crearea conturilor și invitațiile sunt oprite (cod 55000), iar conturile vechi se pot autentifica doar cu ID-ul contului. Dacă două conturi vechi au același nume/e-mail/telefon după normalizare, consola afișează ID-urile lor pentru corectare.

### Setări Supabase (per proiect, din Dashboard)

- Authentication → Sign In / Providers: **Allow new users to sign up = dezactivat**; providerul Email activ (conturile tehnice sunt create deja confirmate, deci nu se trimit e-mailuri); parolă minim 10 caractere cu litere și cifre.
- URL Configuration: Site URL = domeniul mediului.
- E-mailurile Supabase Auth nu se folosesc; e-mailurile sunt trimise de platformă prin serviciul de e-mail (Brevo).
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

Bucketurile R2 private `platforma-corespondenta-staging` și `platforma-corespondenta-production` (bindingul `MAIL_STORAGE` din [wrangler.jsonc](wrangler.jsonc)) trebuie create înainte de primul deploy cu corespondența; altfel deploy-ul eșuează. Cron Trigger-ul (`*/5 * * * *`) este declarat tot acolo. Pașii pentru Email Routing sunt în consola developer → **Ghiduri** → „Corespondența”.

## Protecția datelor (GDPR)

Platforma prelucrează date care pot dezvălui convingeri religioase (programări la spovedanie, duhovnic, apartenență la parohie), deci categorii speciale (art. 9 RGPD). Măsuri implementate:

| Cerință | Implementare |
| --- | --- |
| Securitate (art. 32) | criptare în aplicație a numelor, e-mailurilor, telefoanelor și numelor de grupuri (cheie în afara bazei de date); TLS; RLS și RPC `security definer`; parole doar în Supabase Auth; blocare după încercări eșuate; CSP și antete de securitate; tokenuri de invitație păstrate doar ca hash |
| Minimizare și confidențialitate | enoriașii nu văd cine este programat; lista utilizatorilor este vizibilă doar celor cu drept de creare a conturilor; invitațiile vechi sunt vizibile doar celui care le-a trimis (și administratorilor); membrii se adaugă în grupuri după ID-ul contului, fără căutare în lista utilizatorilor; adresa IP nu se stochează (doar HMAC) |
| Limitarea stocării | invitațiile închise se șterg după 30 de zile; rândurile de blocare după o zi; adresa de livrare a unui abonament se șterge la încheierea lui |
| Acord și retragerea lui | intrarea într-un grup (și reprezentarea) doar după acceptare din profil; părăsirea grupului oricând |
| Acces și portabilitate (art. 15, 20) | Profil → „Descarcă datele mele (JSON)” (`/api/cont/export`) |
| Rectificare (art. 16) | Profil → „Modifică datele personale” (parola curentă pentru identificatorii de autentificare) |
| Ștergere (art. 17) | enoriașul își șterge contul din profil: inactiv imediat, reactivabil de developer 30 de zile, apoi șters definitiv (profil, date legate, cont tehnic) de sarcina programată a Workerului |
| Informare (art. 13) | `/confidentialitate` (publică), cu linkuri din autentificare, invitație și profil – **proiect**, de completat și aprobat |
| Cookie-uri | doar strict necesare (sesiune, sesiune de urgență, temă); fără analiză sau marketing |

Rămân în sarcina Parohiei (nu se pot rezolva din cod): textul final al notei de informare și temeiul juridic (propus: art. 9 alin. (2) lit. d și art. 6 alin. (1) lit. f), duratele de păstrare pentru conturi și programări, registrul activităților de prelucrare (art. 30), contractele de prelucrare (DPA) cu Supabase, Cloudflare și Brevo și verificarea transferurilor în afara SEE (recomandat: proiect Supabase într-o regiune UE), o evaluare de impact (DPIA) dată fiind natura datelor, procedura de notificare a încălcărilor (72 de ore) și regulile pentru minori. Backupurile Supabase conțin în continuare datele șterse până la expirarea lor (dar criptate, fără cheie).

## Decizii deschise

1. **Conturi fără e-mail și telefon** (create manual): se identifică prin ID cont sau nume vizual; parola inițială se comunică personal (nu prin e-mail).
2. **Protecție suplimentară la autentificare**: blocarea după încercări eșuate există; pentru atacuri distribuite se pot adăuga Turnstile și o regulă de rate limiting Cloudflare pe `/api/auth/login`. Limitele proprii ale Supabase Auth văd adresele Workerului, nu ale utilizatorilor.
3. **Calendarul ortodox**: calendar.patriarhia.ro nu oferă un API public documentat; trebuie verificați termenii de utilizare înainte de preluarea automată. Alternativ: import manual periodic.
4. **Import din fotografie**: Workers AI (model vizual) propune structura, utilizatorul confirmă; de stabilit modelul și limitele de cost.
5. **Lista preoților pentru spovedanie**: propunere: preoții sunt utilizatori cu rol `preot` și un marcaj „spovedește”, nu nume fixe în cod.
6. **Domenii și medii**: domeniile pentru staging și producție, contul Cloudflare și responsabilul de aprobare.
7. **Unicitatea numelui vizual**: fiind identificator de autentificare, numele vizual este unic (fără diferență de majuscule).
8. **Google/Facebook**: necesită legarea identității OAuth de un profil existent (doar conturi invitate); de proiectat în adaptor.
9. **Rotația cheii `PERSONAL_DATA_ENCRYPTION_KEY`**: formatul are versiune (`pd1.`), dar recriptarea cu o cheie nouă nu este implementată.
10. **Autentificare în doi pași** pentru developer și administratori (acces la date sensibile): recomandată, neimplementată.
11. **Rectificarea datelor** din profil: implementată; schimbarea e-mailului nu este confirmată printr-un mesaj trimis la noua adresă (o greșeală de tastare se corectează din profil sau de parohie).
12. **Activarea accesului propriu** ulterior pentru un membru creat fără acces: neimplementată (se creează doar la adăugare).
13. **Abonamente – plăți online**: azi plățile se înregistrează doar manual; plata online ar necesita un procesator de plăți (serviciu nou).
14. **Abonamente – reamintiri automate**: reamintirile se trimit la apăsarea unui buton; trimiterea periodică ar necesita un Cron Trigger Cloudflare.
15. **Abonamente – evidența contabilă**: la ștergerea unui cont se șterg și abonamentele și plățile lui; dacă Parohia trebuie să păstreze evidența încasărilor, trebuie stabilită o formă anonimizată și durata de păstrare. Prețul nu este istoric: restanțele se calculează cu prețul curent.
16. **Abonamente pentru membrii unei familii**: deocamdată abonamentul este per cont; administratorul familiei nu îi poate abona pe membri.
17. **Corespondență – păstrare și export**: mesajele nu au o durată de păstrare automată și nu sunt incluse în exportul JSON al datelor (căsuța permite descărcarea .eml). De stabilit durata de păstrare și dacă exportul GDPR trebuie să includă mesajele. La ștergerea unui cont se șterg căsuța lui internă și mesajele din ea; copiile din căsuțele preoților rămân.
18. **Corespondență – confirmări de livrare**: webhook-ul Brevo (livrat/deschis/respins) nu este implementat; starea rămâne „Acceptat de furnizor”. Brevo poate înlocui `Message-ID`, caz în care răspunsurile externe pornesc o conversație nouă în căsuță.
19. **Corespondență – HTML și PDF**: mesajele și șabloanele sunt text simplu; HTML-ul primit se afișează ca text, iar PDF-urile se descarcă (previzualizarea ar cere o bibliotecă nouă, ex. pdf.js).
20. **Jurnalul administrării utilizatorilor**: rândurile (ID-uri de cont și data) se păstrează nelimitat și nu sunt incluse în exportul JSON; de stabilit durata de păstrare. Lista utilizatorilor nu are paginare (cele mai recente 500 de conturi).
21. **Dreptul de ștergere din lista utilizatorilor**: oricine are `utilizatori.creare_manuala` sau `utilizatori.invitare` (inclusiv un moderator) poate șterge definitiv orice cont de enoriaș, fără cerere de ștergere; operația rămâne în jurnal.
20. **Corespondență – rotația `MAIL_ENCRYPTION_KEY`**: formatul are versiune (`MEC1`), dar recriptarea obiectelor existente nu este implementată.