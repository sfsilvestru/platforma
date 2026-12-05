# Titlu: Administrator (preot cu privilegii)

Titlul este ales de developer și poate fi dat doar unui preot.

## Funcții disponibile

Toate funcțiile de [preot](preot.md), plus implicit toate funcțiile de moderare și administrare:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.anunturi_gestionare` | Publicare, editare și fixare anunțuri | planificat |
| `program.editare` | Editare program liturgic | planificat |
| `spovedanie.gestionare` | Gestionare intervale de spovedanie | activ |
| `cateheza.gestionare` | Gestionare conținut cateheze | planificat |
| `pomelnic.gestionare` | Vizualizare și procesare pomelnice | planificat |
| `utilizatori.creare_manuala` | Creare manuală de conturi | activ |
| `utilizatori.invitare` | Invitare utilizatori prin e-mail | activ |
| `privilegii.delegare_moderare` | Delegare funcții de moderare către enoriași | planificat |
| `familie.administrare` | Administrare familie (fără efect pentru preoți: familiile se creează de enoriași) | activ |
| `abonamente.gestionare` | Gestionare servicii cu abonare, abonați și plăți | activ |
| `familie.acordare` | Acordarea dreptului de administrare a familiei | activ |
| `grupuri.aprobare` | Aprobare grupuri sociale, cote de membri și adăugări | activ |
| `utilizatori.stergere` | Procesarea cererilor de ștergere a conturilor (doar enoriași) | activ |
| `corespondenta.anunturi` | Anunțuri către toți enoriașii (intern și prin e-mail) | activ |

## Note

- Vede lista tuturor utilizatorilor, toate invitațiile și jurnalul administrării utilizatorilor (cine a creat, invitat, suspendat sau șters pe cine).
- Pagina `/utilizatori`: conturi noi și invitații, lista utilizatorilor (suspendarea și ștergerea enoriașilor), administratori de familie, aprobări pentru grupuri, cereri de ștergere.
- Pagina `/abonamente/gestionare` (legătura „Gestionare servicii cu abonare” din `/abonamente`): servicii, cereri, abonați, plăți și reamintiri.
- Poate acorda și retrage funcții de **moderare** doar enoriașilor (nu preoților și nu sieși).
- Nu are acces la funcțiile de dezvoltare și nu poate schimba roluri sau titluri.
- Dacă developerul dezactivează global o funcție, administratorul nu o mai are.
- Funcțiile „doar explicit” nu sunt implicite: `cateheza_copii.gestionare` o primește doar dacă i-o acordă developerul.
