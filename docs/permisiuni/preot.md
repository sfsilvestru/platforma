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

Developerul poate acorda individual orice funcție de moderare sau administrare (ex. `program.editare`, `spovedanie.gestionare`) sau poate da titlul de [administrator](administrator.md).

## Note

- Un preot fără titlul de administrator nu poate delega funcții.
- Își poate gestiona programul propriu de spovedanie, poate configura intervalul minim dintre programări (implicit 5 zile) și poate delega accesul la program fără a acorda acces la programele celorlalți preoți. Asocierea pentru administrare se face dacă numele vizual al profilului activ corespunde numelui preotului din program (prefixul „Pr.” este opțional).
- Administratorii nu pot acorda funcții altor preoți; doar developerul poate.
