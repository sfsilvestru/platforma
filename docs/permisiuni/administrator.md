# Titlu: Administrator (preot cu privilegii)

Titlul este ales de developer și poate fi dat doar unui preot.

## Funcții disponibile

Toate funcțiile de [preot](preot.md), plus implicit toate funcțiile de moderare și administrare:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.anunturi_gestionare` | Publicare, editare și fixare anunțuri | planificat |
| `program.editare` | Editare program liturgic | planificat |
| `spovedanie.gestionare` | Gestionare intervale de spovedanie | planificat |
| `cateheza.gestionare` | Gestionare conținut cateheze | planificat |
| `pomelnic.gestionare` | Vizualizare și procesare pomelnice | planificat |
| `utilizatori.creare_manuala` | Creare manuală de conturi | planificat |
| `utilizatori.invitare` | Invitare utilizatori prin e-mail | planificat |
| `privilegii.delegare_moderare` | Delegare funcții de moderare către enoriași | planificat |

## Note

- Vede lista tuturor utilizatorilor.
- Poate acorda și retrage funcții de **moderare** doar enoriașilor (nu preoților și nu sieși).
- Nu are acces la funcțiile de dezvoltare și nu poate schimba roluri sau titluri.
- Dacă developerul dezactivează global o funcție, administratorul nu o mai are.
