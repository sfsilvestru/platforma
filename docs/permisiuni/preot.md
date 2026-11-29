# Rol: Preot

Rol de bază pentru preoții parohiei. Rolul este setat de developer.

## Funcții disponibile

Implicit, aceleași funcții de bază ca un [enoriaș](enorias.md):

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | planificat |
| `spovedanie.programare` | Programare la spovedanie | planificat |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | planificat |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | planificat |
| `pomelnic.trimitere` | Trimitere formular pomelnic | planificat |

Developerul poate acorda individual orice funcție de moderare sau administrare (ex. `program.editare`, `spovedanie.gestionare`) sau poate da titlul de [administrator](administrator.md).

## Note

- Un preot fără titlul de administrator nu poate delega funcții.
- Administratorii nu pot acorda funcții altor preoți; doar developerul poate.
