# Rol: Enoriaș

Rol de bază pentru membrii comunității. Contul se creează doar prin invitație sau manual, de către persoane autorizate.

## Funcții disponibile

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | planificat |
| `spovedanie.programare` | Programare la spovedanie | activ |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | activ |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | planificat |
| `pomelnic.trimitere` | Trimitere formular pomelnic | planificat |
| `grupuri_sociale.solicitare` | Solicitare și administrare grupuri sociale | activ |
| `abonamente.vizualizare` | Abonamente proprii și situația plăților | activ |
| `corespondenta.mesaje` | Mesaje interne cu preoții și căsuțele de e-mail asignate | activ |

Poate primi de la developer:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `familie.administrare` | Administrare familie (membri existenți și conturi noi) | activ |

Developerul îi poate acorda explicit și funcția `grupuri.gestionare` pentru pagina managerială globală.

## Note

- Vede doar propriul profil; nu vede lista celorlalți utilizatori.
- Pagina „Familie și grup social” (`/grupuri`) are două coloane: familia și grupul social. Fără familie, poate solicita una: familia apare imediat cu mesajul că așteaptă aprobarea parohiei și ajunge în „Cereri și atenționări” la utilizatorii cu `grupuri.gestionare`. Poate administra familia sau grupul din care face parte ca administrator; grupul se șterge când nu mai are administratori. Poate cere adăugarea unui membru din `/grupuri` (după aprobarea grupului); cererile se aprobă de utilizatorii cu `grupuri.gestionare`. Ca administrator poate invita un enoriaș cu cont după e-mail, numele vizual exact, telefon sau ID (`public.invite_existing_to_group`, `public.invite_existing_to_group_by_lookup`) și poate alege, pentru fiecare membru, să primească și notificările acestuia (`public.set_group_member_notifications`). Opțiunile pe care nu le poate schimba își arată motivul la trecerea cursorului sau la atingere. Utilizatorii existenți acceptă invitația din aceeași pagină; cei adăugați de un utilizator cu `grupuri.gestionare` intră direct. Un enoriaș poate face parte dintr-o singură familie și dintr-un singur grup social.
- Ca administrator de grup, dacă un membru l-a delegat și are alt duhovnic, vede în `/spovedanie`, sub numele calendarului propriu, butoane mai mici cu calendarul acelui duhovnic și, în paranteză, membrii pentru care îl folosește; acolo programează doar membrii.
- Din profil își poate descărca datele (JSON) și își poate șterge contul: devine inactiv imediat, numele de utilizator, e-mailul și telefonul rămân rezervate 30 de zile (timp în care doar developerul îl poate reactiva), apoi datele se șterg definitiv. La fel poate șterge contul unui membru fără acces propriu pe care îl reprezintă.
- Din profil își modifică datele personale (nume vizual, nume de familie, prenume, telefon, e-mail); schimbarea numelui vizual, a e-mailului sau a telefonului (identificatori de autentificare) cere parola curentă.
- În `/abonamente` cere abonarea la serviciile parohiei (de exemplu ziarul „Lumina”) și vede, pentru abonamentele proprii, până când sunt plătite, restanța și istoricul plăților. Plățile se înregistrează de parohie.
- În `/cateheza-copii` se înscrie pe sine sau, dacă administrează o familie ori un grup social, înscrie membrii reprezentați la o grupă de cateheză; vede apoi, pentru fiecare copil, următoarea întâlnire a fiecărei grupe. Ca membru al grupului din care a fost ales un copil, vede înscrierea și primește notificarea la publicarea întâlnirilor; poate renunța la aceste notificări, de la toți membrii sau doar de la cei aleși.
- Duhovnicul se fixează la prima programare sau se alege din profil. Schimbarea lui anulează programările viitoare la ceilalți preoți.
- În `/spovedanie` vede „Programările mele”; o programare dintr-o sesiune ștearsă sau anulată de preot apare ca inactivă, nu mai contează la intervalul minim și poate fi ștearsă sau păstrată ca referință. Când preotul îi anulează, îi mută sau îi pune o programare, primește un singur e-mail (fără detalii, cu link către platformă) după ce preotul confirmă modificările; poate primi și anunțul de locuri noi de la duhovnicul său. Sesiunile aflate încă în editare nu sunt vizibile.
- În programul duhovnicului își vede numele vizual pe locul rezervat. Dacă administrează o familie sau un grup social, fereastra de rezervare are butoanele „PERSONAL” (preselectat) și câte unul pentru fiecare membru pe care îl poate programa la acest preot; pe locurile proprii sau ale membrilor vede numele titularului, poate schimba titularul (pe sine sau alt membru) și poate anula programarea.
- În „Spovedanie Live” (`/spovedanie/live`) urmărește desfășurarea sesiunii (fără numele celorlalți), vede estimarea rândului său, primește chemarea preotului și îl poate anunța că întârzie, că nu poate veni sau că este deja în biserică (cu cel mult o oră înainte de interval). Cu o programare în ziua respectivă, ecranul este împărțit (sus/jos pe telefon ținut vertical, stânga/dreapta în landscape): programarea proprie și lista locurilor zilei, derulabilă, centrată pe locul său și cu locul aflat „În curs” evidențiat. Glisând spre stânga ajunge la rugăciunile dinainte și de după Sfânta Spovedanie, afișate ca pagini de carte.
- În `/corespondenta` scrie oricărui preot cu căsuță personală sau parohiei și primește răspunsurile și anunțurile; mesajele interne nu sunt trimise prin e-mail. Răspunsurile preoților pot sosi și pe e-mail, dacă profilul are adresă.
- Dacă primește cel puțin o funcție de moderare, devine automat **Moderator** (vezi [moderator.md](moderator.md)).
