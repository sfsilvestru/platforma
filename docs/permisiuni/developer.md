# Rol: Developer

Acces tehnic complet. Contul developer principal se autentifică exclusiv cu variabilele Workerului `DEVELOPER_USERNAME` / `DEVELOPER_PASSWORD`; profilul său (`is_env_developer`) este creat automat la prima autentificare. Statutul de developer (`profiles.is_developer`) nu poate fi acordat din interfață (vezi [Readme.md](../../Readme.md#contul-developer)).

## Funcții disponibile

Implicit **toate** funcțiile din [functii.md](functii.md) (de bază, moderare, administrare și dezvoltare), inclusiv cele dezactivate global și cele adăugate ulterior, fără a fi nevoie să fie acordate. Regula este aplicată în baza de date (`public.profile_has_function`). Funcțiile exclusive:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `dezvoltator.panou` | Acces la consola /admin/developer | activ |
| `dezvoltator.privilegii` | Matrice utilizatori × funcții, rol de bază și titlu de administrator | activ |
| `dezvoltator.spovedanie` | Administrare calendare și istoric spovedanie | activ |
| `dezvoltator.functii` | Activare și dezactivare globală a funcțiilor | activ |
| `dezvoltator.componente` | Afișarea sau ascunderea globală a componentelor vizuale | activ |
| `dezvoltator.corespondenta` | Configurare corespondență: domeniu, căsuțe, membri, redirecționări, șabloane | activ |
| `dezvoltator.continut` | Aspect și conținut: texte editabile și nota de informare Markdown | activ |

Funcții folosite din consolă (implicite pentru developer):

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `utilizatori.creare_manuala` | Creare manuală de conturi, cu orice rol de bază; lista, suspendarea și ștergerea oricărui cont non-developer | activ |
| `utilizatori.invitare` | Invitare utilizatori prin e-mail, cu orice rol de bază | activ |
| `grupuri.gestionare` | Administrare globală familie și grupuri sociale (doar explicit) | activ |

## Consola developer

Pagina `/grupuri/gestionare` este disponibilă preoților și enoriașilor cărora developerul le acordă explicit `grupuri.gestionare` din matricea de privilegii sau din comutatorul „Administrare familii și grupuri” al fiecărui utilizator din tabul `creare`. Funcția nu este implicită pentru administratori.

Instrumentele sunt grupate pe taburi (`/admin/developer?tab=…`):

- **Creare și administrare utilizatori** (`creare`, primul tab și cel implicit): formular comun (nume vizual, nume de familie, prenume, telefon, e-mail, rol de bază, parolă inițială și bifa pentru profil fără acces propriu) – cu e-mail se rezervă ID-ul și se pregătește invitația (parola se dezactivează, cu excepție explicită pentru un cont activ cu parolă), fără e-mail sunt obligatorii numele vizual și parola dacă nu este bifat „Fără acces propriu”; lista tuturor utilizatorilor (fără developeri) cu căutare și filtre pe coloane (ID, utilizator, contact, rol, stare), comutatoarele pentru `grupuri.gestionare` și pentru accesul la pagina `/utilizatori` („Creare utilizatori”: `utilizatori.invitare` + `utilizatori.creare_manuala`), starea invitației și butoanele „Modifică” (readuce datele în formular), „Trimite invitația”, „Suspendă” și „Șterge”; conturile șterse de utilizatori (reactivare sau ștergere definitivă înainte de cele 30 de zile); jurnalul operațiilor (cine a creat, invitat, suspendat sau șters pe cine; ultimele 500 pentru developer), cu căutare, filtre în capul de tabel și – doar pentru developer – selecția uneia, mai multor sau tuturor înregistrărilor vizibile și ștergerea lor (`public.developer_user_admin_log_delete`);
- **Utilizatori și privilegii** (`privilegii`): matricea utilizatori × funcții, rolul de bază, titlul de administrator și crearea, redenumirea, ștergerea și asocierea calendarelor de spovedanie cu profilurile preoților; ștergerea unui calendar elimină datele asociate și dezleagă enoriașii asignați, fără a șterge conturile;
- **Funcții platformă** (`functii`): afișarea/ascunderea componentelor vizuale (capitolele din antet, nota de informare privind datele personale pe pagina de autentificare și în profil) și activarea/dezactivarea globală a funcțiilor;
- **Integrări** (`integrari`): configurările OAuth, Cloudinary și R2 (foto);
- **Corespondență** (`corespondenta`): domeniul și recepția, furnizorul de trimitere (Brevo, Cloudflare; test de conexiune și e-mail de test), adaptorul DNS / Email Routing, stocarea .eml, modul de redirecționare, căsuțele, redirecționările și șabloanele;
- **Date personale** (`date`): starea criptării, criptarea datelor rămase în clar după migrare, completarea indexului de unicitate pentru numele familiilor și grupurilor existente (raportează numele duplicate) și editorul Markdown al notei de informare;
- **Aspect și conținut** (`continut`): descrierea și textul de instalare din pagina de bun venit, precum și rugăciunile din Spovedanie Live, editabile în Markdown și previzualizabile;
- **Ghiduri** (`ghiduri`): pașii de înrolare în servicii (Brevo, Cloudflare, Supabase) și schimbarea furnizorului de e-mail; disponibil și în modul doar citire.

## Note

- Poate acorda orice funcție de moderare sau administrare oricărui utilizator.
- Poate schimba rolul de bază (enoriaș/preot) și titlul de administrator (doar pentru preoți).
- Pagina `/admin/developer` nu apare pentru alți utilizatori și răspunde cu 404.
