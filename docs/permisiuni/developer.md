# Rol: Developer

Acces tehnic complet. Contul developer principal se autentifică exclusiv cu variabilele Workerului `DEVELOPER_USERNAME` / `DEVELOPER_PASSWORD`; profilul său (`is_env_developer`) este creat automat la prima autentificare. Statutul de developer (`profiles.is_developer`) nu poate fi acordat din interfață (vezi [Readme.md](../../Readme.md#contul-developer)).

## Funcții disponibile

Toate funcțiile din [functii.md](functii.md), inclusiv cele dezactivate global, plus funcțiile exclusive:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `dezvoltator.panou` | Acces la panoul /admin/developer | activ |
| `dezvoltator.privilegii` | Matrice utilizatori × funcții, rol de bază și titlu de administrator | activ |
| `dezvoltator.functii` | Activare și dezactivare globală a funcțiilor | activ |

## Note

- Poate acorda orice funcție de moderare sau administrare oricărui utilizator.
- Poate schimba rolul de bază (enoriaș/preot) și titlul de administrator (doar pentru preoți).
- Pagina `/admin/developer` nu apare pentru alți utilizatori și răspunde cu 404.
