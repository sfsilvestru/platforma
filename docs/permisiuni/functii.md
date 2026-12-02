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
| Developer | orice funcție de moderare sau administrare; rolul de bază; titlul de administrator | oricui (administrator și `familie.acordare` doar preoților; `familie.administrare` doar enoriașilor) |
| Administrator (prin `privilegii.delegare_moderare`) | funcții de moderare, fără `familie.administrare` | doar enoriașilor, nu sieși |
| Preot cu `familie.acordare` (implicită pentru administratori) | `familie.administrare` | doar enoriașilor |
| Ceilalți | nimic | — |

Titlul **Moderator** apare automat pentru un enoriaș care are cel puțin o funcție acordată explicit. Titlul **Administrator** este ales de developer și se poate da doar preoților.

## Funcții

Stare: **activ** = implementată; **planificat** = definită în catalog și în baza de date, dar interfața/fluxul nu sunt încă implementate.

### Bază

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | Avizier | planificat | Pagina de după autentificare: anunțuri fixate (stânga) și programul liturgic al săptămânii (dreapta). Structura paginii există; conținutul nu. |
| `spovedanie.programare` | Programare la spovedanie | Programator spovedanie | activ | Un enoriaș este asignat unui duhovnic la prima rezervare sau din profil; schimbarea anulează rezervările viitoare la alți preoți. Poate rezerva/anula locuri la preotul asignat, respectând intervalul minim configurat de acesta. Identitatea altor enoriași rămâne ascunsă. Dacă preotul șterge o sesiune, programările ei rămân vizibile ca inactive (nu mai ocupă locul și nu contează la intervalul minim); enoriașul le poate păstra ca referință sau le poate șterge. În „Spovedanie Live” (`/spovedanie/live`) urmărește sesiunile zilei fără numele celorlalți (doar intervalele ocupate și bifate), vede câte persoane sunt înaintea lui și ora estimată, primește chemarea preotului și îl poate anunța că întârzie, că nu poate veni sau, cu cel mult o oră înainte de interval, că este deja în biserică. Sesiunile aflate în editare nu sunt vizibile până la confirmare; programarea anulată de preot rămâne vizibilă ca inactivă, iar schimbările făcute de preot sunt anunțate printr-un e-mail fără detalii. Dacă preotul a dezactivat intervalul minim, rezervările nu mai sunt limitate de acesta. |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | Cateheza copii | planificat | Consultarea întâlnirilor și materialelor de cateheză pentru copii. |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | Cateheza adulți | planificat | Consultarea întâlnirilor și materialelor de cateheză pentru adulți. |
| `pomelnic.trimitere` | Trimitere formular pomelnic | Formulare pomelnic | planificat | Completarea și trimiterea unui pomelnic pentru vii sau adormiți. |
| `grupuri_sociale.solicitare` | Solicitare și administrare grupuri sociale | Grupuri | activ | Un enoriaș solicită un grup social (maximum 5 active sau în așteptare), utilizabil după aprobare (`grupuri.aprobare`). În grupul aprobat adaugă enoriași existenți după ID-ul contului (cu acordul lor și aprobare) și creează conturi noi, cu sau fără acces propriu, în limita cotei aprobate. Îi poate programa la spovedanie pe membrii activi (`/grupuri`). |
| `abonamente.vizualizare` | Abonamente proprii și situația plăților | Abonamente | activ | Pagina `/abonamente`: serviciile cu abonare active (de exemplu ziarul „Lumina”), cu prețul pe perioadă; cererea de abonare (exemplare, ridicare de la biserică sau livrare la domiciliu, cu adresă criptată, dacă serviciul o permite), confirmată de un gestionar; pentru fiecare abonament propriu: starea, plătit până la, restanța (perioade și sumă), următoarea perioadă de plată și istoricul plăților. Retragerea cererii neconfirmate și modificarea livrării (`public.request_subscription`, `public.my_subscriptions`, `public.update_subscription_details`). |
| `corespondenta.mesaje` | Mesaje interne cu preoții și căsuțele de e-mail asignate | Corespondență | activ | Pagina `/corespondenta`. Fiecare utilizator are o căsuță internă (creată la prima deschidere) din care scrie oricărui preot cu căsuță personală sau parohiei; mesajele rămân doar în platformă (nu trec prin furnizorul de e-mail). Titularul unei căsuțe personale de preot și membrii asignați de developer unei căsuțe (inclusiv căsuța comună a parohiei) văd și gestionează căsuța: foldere, citit/necitit, arhivă, ștergere recuperabilă și definitivă, descărcare .eml, agendă de contacte (categorii, blocare, spam), compunere internă, externă sau ambele (implicit ambele dacă destinatarul are e-mail), ciorne și șabloane. Titularul căsuței personale își alege o adresă privată de redirecționare, iar membrii căsuței comune îi gestionează adresele de redirecționare (cel mult 10, active după confirmarea developerului). Accesul este verificat în baza de date (`public.mail_profile_can_access`). |

### Moderare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `avizier.anunturi_gestionare` | Publicare, editare și fixare anunțuri | Avizier | planificat | Crearea, editarea, fixarea cu pin, ordonarea și retragerea anunțurilor de pe avizier. |
| `program.editare` | Editare program liturgic | Program liturgic | planificat | Pagina de editare a programului: preluarea sărbătorilor din calendarul ortodox pe 1–2 luni, import automat din fotografie, editare manuală, adăugare și eliminare de rânduri. |
| `spovedanie.gestionare` | Gestionare intervale de spovedanie | Programator spovedanie | activ | Acces global acordat de developer sau implicit administratorilor. Preotul își gestionează propriul program, iar delegații primesc acces limitat la programul acelui preot. Profilul titularului este asociat după numele vizual. Intervalele se verifică împotriva blocajelor liturgice introduse manual în fiecare calendar. Ștergerea unei sesiuni cu programări le transformă în programări inactive, vizibile în continuare în gestionarea programului. Pagina `/spovedanie/live` („Spovedanie Live”) afișează sesiunile zilei, centrate pe ora curentă, și permite consemnarea prezenței (Prezent/Absent), chemarea enoriașului (clopoțel), vizualizarea anunțurilor lui (întârziere, absență, sosire, marcate cu o bulină până la confirmare) și înlocuirea persoanei de pe loc cu alt enoriaș sau cu un nume extern (criptat); lista tuturor enoriașilor pentru înlocuire este disponibilă doar titularului, gestionarilor globali și developerului, delegații pot introduce doar nume. Calendarul de gestionare (`/spovedanie/gestionare`) arată numele celor programați și se modifică doar în modul editare (o editare deschisă per calendar, păstrată între vizite, `public.start_confession_edit`): sesiunile noi rămân nepublicate până la confirmare, iar anulările, mutările și punerea altui enoriaș pe loc (asignat preotului sau fără duhovnic, fără interval minim) eliberează sau ocupă locurile imediat. La confirmare (`public.confirm_confession_edit`) enoriașii afectați primesc un singur e-mail per persoană, după efectul net, iar gestionarul alege dacă trimite notificarea de locuri noi enoriașilor asignați (rămâne disponibilă și ulterior). Titularul și developerul configurează condițiile de eligibilitate: intervalul minim (1–365 de zile) sau dezactivarea lui. |
| `cateheza.gestionare` | Gestionare conținut cateheze | Cateheze | planificat | Publicarea și editarea întâlnirilor și materialelor de cateheză (copii și adulți). |
| `pomelnic.gestionare` | Vizualizare și procesare pomelnice | Formulare pomelnic | planificat | Consultarea și marcarea pomelnicelor primite. |
| `utilizatori.creare_manuala` | Creare manuală de conturi | Utilizatori | activ | Crearea unui cont activ cu parolă inițială: nume vizual și parolă obligatorii; nume de familie, prenume, e-mail și telefon opționale (`public.create_profile`, endpoint `/api/utilizatori/creare`). În formularul comun, completarea e-mailului dezactivează parola (înrolare prin invitație); contul cu e-mail și parolă se creează doar prin excepția explicită din formular. Dă acces și la lista utilizatorilor (`public.managed_users_list`; toți în afară de developeri) și la suspendarea/reactivarea și ștergerea enoriașilor din listă (`public.set_account_suspended`, `public.delete_managed_account`, endpoint `/api/utilizatori/cont`; developerul gestionează orice cont non-developer). Fiecare operație se consemnează în jurnal (`public.user_admin_log`). Doar developerul poate alege rolul de preot. Interfața: consola developer (tabul „Creare și administrare utilizatori”) și pagina `/utilizatori`. |
| `familie.administrare` | Administrare familie (membri existenți și conturi noi) | Grupuri | activ | Acordată doar enoriașilor, de developer sau de un preot cu `familie.acordare` (nu prin `privilegii.delegare_moderare`). Enoriașul își creează familia (una singură pe persoană), adaugă enoriași existenți după ID-ul contului (intră după acordul lor din profil), creează membri noi cu sau fără acces propriu în limita cotei aprobate de un administrator și îi programează la spovedanie. Retragerea dreptului dezactivează familia. Ca orice funcție acordată, aduce titlul de Moderator. |
| `abonamente.gestionare` | Gestionare servicii cu abonare, abonați și plăți | Abonamente | activ | Pagina `/abonamente/gestionare` (legătură din `/abonamente`): servicii (nume, descriere, perioadă lunară/trimestrială/semestrială/anuală, preț pe exemplar, livrare la domiciliu, activ/inactiv; perioada nu se mai schimbă după prima abonare); confirmarea (cu luna de început) sau respingerea cererilor; abonarea directă după ID-ul contului; înregistrarea manuală a plăților pe perioade întregi (sumă, modalitate, dată) și anularea ultimei plăți; încheierea abonamentului (adresa se șterge); reamintiri de plată prin e-mail pentru abonații cu restanță (cel mult o dată la 7 zile). La confirmare abonatul este anunțat prin e-mail, fără detalii. Implicită pentru administratori; se poate acorda unui preot sau voluntar. |

### Administrare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `utilizatori.invitare` | Invitare utilizatori prin e-mail | Utilizatori | activ | Înrolare în doi pași: din formularul comun, adresa de e-mail este suficientă (numele vizual, numele de familie, prenumele și telefonul sunt opționale) și rezervă ID-ul contului într-un profil inactiv (`public.create_enrollment`); din lista utilizatorilor (`public.managed_users_list`) se trimite sau se retrimite invitația (`public.send_enrollment_invitation`; linkul este valabil 7 zile, iar unul nou îl invalidează pe cel anterior). Invitatul completează pe `/invitatie` cel puțin numele vizual, numele de familie și prenumele (precompletate, dacă au fost introduse, și modificabile), telefonul opțional și parola. Pentru conturile create cu parolă și e-mail, „Trimite invitația” trimite numele vizual, ID-ul și mențiunea că parola inițială se află de la parohie, cu link spre autentificare (`public.account_notice_target`, `public.record_account_notice`, endpoint `/api/utilizatori/anunt`). Lista, suspendarea și ștergerea sunt ca la `utilizatori.creare_manuala`. Invitațiile închise se șterg după 30 de zile. Doar developerul poate înrola preoți. Interfața: consola developer și pagina `/utilizatori`. |
| `privilegii.delegare_moderare` | Delegare funcții de moderare către enoriași | Privilegii | planificat | Acordarea și retragerea funcțiilor de moderare enoriașilor. Regula este deja aplicată în `public.set_user_function`; lipsește interfața pentru administratori. |
| `familie.acordare` | Acordarea dreptului de administrare a familiei | Grupuri | activ | Se acordă de developer doar preoților (implicită pentru administratori). Preotul acordă și retrage `familie.administrare` enoriașilor, după ID-ul contului, din pagina `/utilizatori` (`public.set_family_admin`). |
| `grupuri.aprobare` | Aprobare grupuri sociale, cote de membri și adăugări | Grupuri | activ | Aprobă sau respinge grupurile sociale noi, cotele de conturi noi (familii și grupuri sociale) și enoriașii existenți adăugați într-un grup social (`public.group_approvals`, `public.decide_group_request`, `public.decide_group_member`). Nimeni nu își aprobă propriile cereri. |
| `utilizatori.stergere` | Procesarea cererilor de ștergere a conturilor | Utilizatori | activ | Cererile se fac din profil (sau de reprezentant, pentru membrii fără acces propriu). Administratorul șterge definitiv doar enoriași cu cerere; developerul orice cont în afară de developeri (`public.delete_profile_account`, apoi contul tehnic prin adaptor). Un cont care administrează membri fără acces propriu se șterge după aceștia. Ștergerea se consemnează în jurnalul administrării utilizatorilor. |
| `corespondenta.anunturi` | Anunțuri către toți enoriașii (intern și prin e-mail) | Corespondență | activ | Destinatarul „Toți enoriașii” la compunerea dintr-o căsuță a parohiei sau a unui preot: o copie în căsuța internă a fiecărui utilizator activ și, opțional, câte un e-mail separat celor cu adresă, trimis în fundal câte 40 la 5 minute (`public.mail_record_broadcast`). Cel mult 5 anunțuri pe zi pentru fiecare expeditor. |

### Dezvoltare

| Cheie | Funcție | Secțiune | Stare | Descriere |
| --- | --- | --- | --- | --- |
| `dezvoltator.panou` | Acces la panoul /admin/developer | Dezvoltare | activ | Pagina ascunsă a developerului; pentru ceilalți utilizatori răspunde cu 404. |
| `dezvoltator.privilegii` | Matrice utilizatori × funcții | Dezvoltare | activ | Tabel cu utilizatorii și coloane de funcții, cu bifare/debifare; schimbarea rolului de bază și a titlului de administrator. |
| `dezvoltator.functii` | Activare și dezactivare globală a funcțiilor | Dezvoltare | activ | Oprirea temporară a unei funcții pentru toți utilizatorii, cu excepția developerului. |
| `dezvoltator.componente` | Afișarea sau ascunderea globală a componentelor vizuale | Dezvoltare | activ | Tabelul „Componente vizuale” din tabul „Funcții platformă”: capitolele din antet și trimiterile către nota de informare privind datele personale (autentificare, profil), în `public.ui_components` (`public.set_ui_component_visible`). Ascunderea este doar vizuală, pentru toți utilizatorii; accesul rămâne la funcții. |
| `dezvoltator.corespondenta` | Configurare corespondență: domeniu, căsuțe, membri, redirecționări, șabloane | Dezvoltare | activ | Tabul „Corespondență” din consola developer: domeniul adreselor, adresa de redirecționare a platformei și pornirea recepției; adaptoarele (furnizorul de trimitere – unul singur activ –, adaptorul DNS / Email Routing Cloudflare, adaptoarele de stocare .eml cu cel principal), modul de redirecționare (prin platformă sau directă); căsuța comună a parohiei și căsuțele personale ale preoților (adresă și titular), membrii asignați, adresele de redirecționare ale căsuței comune (adăugate și de membrii ei), confirmarea adreselor de redirecționare și șabloanele de mesaje. Developerul nu citește căsuțele în care nu este membru. |

## Adăugarea unei funcții noi

1. Adaugă intrarea în [src/lib/permissions/catalog.ts](../../src/lib/permissions/catalog.ts).
2. Creează o migrare nouă în `supabase/migrations/` care inserează cheia în `public.app_functions` (nu modifica migrările deja aplicate).
3. Documentează funcția în acest fișier și în fiecare fișier de rol care o are disponibilă.
4. Folosește `has_function('cheie')` în politicile RLS și `Astro.locals.functions` în interfață; dacă funcția protejează o rută, adaug-o în [src/lib/permissions/routes.ts](../../src/lib/permissions/routes.ts).
5. Când funcționalitatea este implementată, schimbă starea în `activ` aici și în catalog.
