# Titlu: Moderator (enoriaș cu privilegii)

Titlul nu se alege manual: apare automat pentru un enoriaș care are cel puțin o funcție acordată explicit. Funcțiile pot fi acordate de developer sau de un administrator (doar cele de moderare).

## Funcții disponibile

Un moderator căruia developerul sau un administrator i-a acordat `spovedanie.gestionare` poate gestiona toate programele de spovedanie. Un preot poate delega separat doar propriul program.

Toate funcțiile de [enoriaș](enorias.md), plus funcțiile acordate individual dintre:

| Cheie | Funcție | Acordată de | Stare |
| --- | --- | --- | --- |
| `avizier.anunturi_gestionare` | Publicare, editare și fixare anunțuri | developer, administrator | planificat |
| `program.editare` | Editare program liturgic | developer, administrator | planificat |
| `spovedanie.gestionare` | Gestionare intervale de spovedanie | developer, administrator | activ |
| `cateheza.gestionare` | Gestionare conținut cateheze | developer, administrator | planificat |
| `pomelnic.gestionare` | Vizualizare și procesare pomelnice | developer, administrator | planificat |
| `utilizatori.creare_manuala` | Creare manuală de conturi (doar enoriași); lista utilizatorilor, suspendarea și ștergerea enoriașilor | developer, administrator | activ |
| `familie.administrare` | Administrare familie (membri existenți și conturi noi) | developer, preot cu `familie.acordare`, automat la cotă inițială pozitivă | activ |
| `abonamente.gestionare` | Gestionare servicii cu abonare, abonați și plăți | developer, administrator | activ |

Funcțiile de administrare (`utilizatori.invitare`, `privilegii.delegare_moderare`, `grupuri.aprobare`, `utilizatori.stergere`, `corespondenta.anunturi`) pot fi acordate unui enoriaș doar de developer.

Gestionarea catehezei pentru copii se acordă tot doar de developer (și nu este implicită pentru administratori):

| Cheie | Funcție | Acordată de | Stare |
| --- | --- | --- | --- |
| `cateheza_copii.gestionare` | Gestionare cateheză copii: programe, întâlniri, înscrieri (`/cateheza-copii/gestionare`) | developer | activ |

## Note

- Un moderator nu poate delega funcții altor utilizatori.
