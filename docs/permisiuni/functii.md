# Catalogul funcțiilor platformei

Acesta este catalogul descriptiv al tuturor funcțiilor (privilegiilor) platformei. Sursa canonică pentru cod este [src/lib/permissions/catalog.ts](../../src/lib/permissions/catalog.ts), iar pentru baza de date tabelul `public.app_functions`. Testul [tests/permissions-catalog.test.ts](../../tests/permissions-catalog.test.ts) eșuează dacă cele trei surse nu sunt sincronizate.

## Cum se evaluează accesul

Evaluarea se face în baza de date, prin `public.profile_has_function` (folosită de `has_function()` și `my_functions()`):

1. Un cont inactiv nu are nicio funcție.
2. Developerul are toate funcțiile, inclusiv pe cele dezactivate global.
3. O funcție dezactivată global de developer nu este disponibilă altor utilizatori.
4. Funcțiile **bază** sunt disponibile oricărui utilizator activ.
5. Funcțiile **dezvoltare** sunt exclusiv ale developerului.
6. Un preot cu titlul de **administrator** are implicit toate funcțiile de **moderare** și **administrare**.
7. Altfel, utilizatorul are doar funcțiile acordate explicit (`public.user_functions`).

## Cine poate acorda funcții

| Cine acordă | Ce poate acorda | Cui |
| --- | --- | --- |
| Developer | orice funcție de moderare sau administrare; rolul de bază; titlul de administrator | oricui (administrator doar preoților) |
| Administrator (prin `privilegii.delegare_moderare`) | funcții de moderare | doar enoriașilor, nu sieși |
| Ceilalți | nimic | — |

Titlul **Moderator** apare automat pentru un enoriaș care are cel puțin o funcție acordată explicit. Titlul **Administrator** este ales de developer și se poate da doar preoților.

## Funcții

Stare: **activ** = implementată; **planificat** = definită în catalog și în baza de date, dar interfața/fluxul nu sunt încă implementate.

### Bază

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | Avizier | planificat | Pagina de după autentificare: anunțuri fixate (stânga) și programul liturgic al săptămânii (dreapta). Structura paginii există; conținutul nu. |
| `spovedanie.programare` | Programare la spovedanie | Programator spovedanie | activ | Un enoriaș este asignat unui duhovnic la prima rezervare sau din profil; schimbarea anulează rezervările viitoare la alți preoți. Poate rezerva/anula locuri la preotul asignat, respectând intervalul minim configurat de acesta. Identitatea altor enoriași rămâne ascunsă. |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | Cateheza copii | planificat | Consultarea întâlnirilor și materialelor de cateheză pentru copii. |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | Cateheza adulți | planificat | Consultarea întâlnirilor și materialelor de cateheză pentru adulți. |
| `pomelnic.trimitere` | Trimitere formular pomelnic | Formulare pomelnic | planificat | Completarea și trimiterea unui pomelnic pentru vii sau adormiți. |

### Moderare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `avizier.anunturi_gestionare` | Publicare, editare și fixare anunțuri | Avizier | planificat | Crearea, editarea, fixarea cu pin, ordonarea și retragerea anunțurilor de pe avizier. |
| `program.editare` | Editare program liturgic | Program liturgic | planificat | Pagina de editare a programului: preluarea sărbătorilor din calendarul ortodox pe 1–2 luni, import automat din fotografie, editare manuală, adăugare și eliminare de rânduri. |
| `spovedanie.gestionare` | Gestionare intervale de spovedanie | Programator spovedanie | activ | Acces global acordat de developer sau implicit administratorilor. Preotul își gestionează propriul program, iar delegații primesc acces limitat la programul acelui preot. Profilul titularului este asociat după numele vizual. Intervalele se verifică împotriva blocajelor liturgice introduse manual în fiecare calendar. |
| `cateheza.gestionare` | Gestionare conținut cateheze | Cateheze | planificat | Publicarea și editarea întâlnirilor și materialelor de cateheză (copii și adulți). |
| `pomelnic.gestionare` | Vizualizare și procesare pomelnice | Formulare pomelnic | planificat | Consultarea și marcarea pomelnicelor primite. |
| `utilizatori.creare_manuala` | Creare manuală de conturi | Utilizatori | activ | Crearea unui cont fără invitație: nume vizual și parolă inițială obligatorii, e-mail și telefon opționale (`public.create_profile`, endpoint `/api/utilizatori/creare`). Doar developerul poate alege rolul de preot. Interfața există deocamdată doar în consola developer (tabul „Creare utilizatori”). |

### Administrare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `utilizatori.invitare` | Invitare utilizatori prin e-mail | Utilizatori | activ | Trimiterea unei invitații (doar adresa de e-mail) prin Brevo; linkul este valabil 7 zile și se folosește o singură dată, iar invitatul își alege numele vizual și parola pe `/invitatie`. Include lista și anularea invitațiilor în așteptare (`public.create_invitation`, `public.revoke_invitation`). Doar developerul poate invita preoți. Interfața există deocamdată doar în consola developer. |
| `privilegii.delegare_moderare` | Delegare funcții de moderare către enoriași | Privilegii | planificat | Acordarea și retragerea funcțiilor de moderare enoriașilor. Regula este deja aplicată în `public.set_user_function`; lipsește interfața pentru administratori. |

### Dezvoltare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `dezvoltator.panou` | Acces la panoul /admin/developer | Dezvoltare | activ | Pagina ascunsă a developerului; pentru ceilalți utilizatori răspunde cu 404. |
| `dezvoltator.privilegii` | Matrice utilizatori × funcții | Dezvoltare | activ | Tabel cu utilizatorii și coloane de funcții, cu bifare/debifare; schimbarea rolului de bază și a titlului de administrator. |
| `dezvoltator.functii` | Activare și dezactivare globală a funcțiilor | Dezvoltare | activ | Oprirea temporară a unei funcții pentru toți utilizatorii, cu excepția developerului. |

## Adăugarea unei funcții noi

1. Adaugă intrarea în [src/lib/permissions/catalog.ts](../../src/lib/permissions/catalog.ts).
2. Creează o migrare nouă în `supabase/migrations/` care inserează cheia în `public.app_functions` (nu modifica migrările deja aplicate).
3. Documentează funcția în acest fișier și în fiecare fișier de rol care o are disponibilă.
4. Folosește `has_function('cheie')` în politicile RLS și `Astro.locals.functions` în interfață; dacă funcția protejează o rută, adaug-o în [src/lib/permissions/routes.ts](../../src/lib/permissions/routes.ts).
5. Când funcționalitatea este implementată, schimbă starea în `activ` aici și în catalog.
