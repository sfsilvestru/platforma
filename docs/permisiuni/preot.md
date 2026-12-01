# Rol: Preot

Rol de bază pentru preoții parohiei. Rolul este setat de developer.

## Funcții disponibile

Implicit, aceleași funcții de bază ca un [enoriaș](enorias.md):

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | planificat |
| `spovedanie.programare` | Programare la spovedanie | activ |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | planificat |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | planificat |
| `pomelnic.trimitere` | Trimitere formular pomelnic | planificat |
| `grupuri_sociale.solicitare` | Solicitare grupuri sociale (doar conturile de enoriaș pot crea grupuri) | activ |
| `abonamente.vizualizare` | Abonamente proprii și situația plăților | activ |

Developerul poate acorda individual orice funcție de moderare sau administrare (ex. `program.editare`, `spovedanie.gestionare`) sau poate da titlul de [administrator](administrator.md). Funcții relevante pentru gestionarea utilizatorilor:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `utilizatori.invitare` | Invitare enoriași prin e-mail, din pagina `/utilizatori` | activ |
| `familie.acordare` | Acordarea dreptului de administrare a familiei | activ |

Pentru evidența abonamentelor (de exemplu ziarul „Lumina”), developerul îi poate acorda:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `abonamente.gestionare` | Gestionare servicii cu abonare, abonați și plăți (`/abonamente/gestionare`) | activ |

## Note

- Un preot fără titlul de administrator nu poate delega funcții.
- Își gestionează programul propriu de spovedanie dacă developerul i-a asociat profilul cu un calendar (consola developer → „Calendare de spovedanie”; asocierile existente după nume au fost păstrate la migrarea de criptare). Își poate configura intervalul minim dintre programări (implicit 5 zile) și poate delega accesul la program fără a acorda acces la programele celorlalți preoți.
- Administratorii nu pot acorda funcții altor preoți; doar developerul poate.
