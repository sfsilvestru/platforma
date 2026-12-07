# Rol: Preot

Rol de bază pentru preoții parohiei. Rolul este setat de developer.

## Funcții disponibile

Implicit, aceleași funcții de bază ca un [enoriaș](enorias.md):

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `avizier.vizualizare` | Vizualizare avizier și program liturgic | planificat |
| `spovedanie.programare` | Programare la spovedanie | activ |
| `cateheza_copii.vizualizare` | Acces la Cateheza copii | activ |
| `cateheza_adulti.vizualizare` | Acces la Cateheza adulți | planificat |
| `pomelnic.trimitere` | Trimitere formular pomelnic | planificat |
| `grupuri_sociale.solicitare` | Solicitare grup social sau familie (așteaptă aprobarea parohiei) și cereri de membri noi | activ |
| `abonamente.vizualizare` | Abonamente proprii și situația plăților | activ |
| `corespondenta.mesaje` | Căsuța personală de e-mail, căsuțele asignate și mesajele interne | activ |

Developerul poate acorda individual orice funcție de moderare sau administrare (ex. `program.editare`, `spovedanie.gestionare`) sau poate da titlul de [administrator](administrator.md). Funcții relevante pentru gestionarea utilizatorilor:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `utilizatori.invitare` | Invitare enoriași prin e-mail, din pagina `/utilizatori`; vede lista utilizatorilor și poate suspenda sau șterge enoriași | activ |
| `familie.acordare` | Acordarea dreptului de administrare a familiei | activ |
| `grupuri.gestionare` | Administrare globală familie și grupuri sociale (doar explicit de la developer) | activ |

Pentru evidența abonamentelor (de exemplu ziarul „Lumina”), developerul îi poate acorda:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `abonamente.gestionare` | Gestionare servicii cu abonare, abonați și plăți (`/abonamente/gestionare`) | activ |

Pentru anunțurile către toată parohia:

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `corespondenta.anunturi` | Anunțuri către toți enoriașii (intern și prin e-mail) | activ |

Pentru cateheza copiilor (doar de la developer, nici administratorii nu o au implicit):

| Cheie | Funcție | Stare |
| --- | --- | --- |
| `cateheza_copii.gestionare` | Gestionare cateheză copii: programe, întâlniri, înscrieri (`/cateheza-copii/gestionare`) | activ |

## Note

- Un preot fără titlul de administrator nu poate delega funcții.
- Își gestionează programul propriu de spovedanie dacă developerul i-a asociat profilul cu un calendar (consola developer → „Calendare de spovedanie”; asocierile existente după nume au fost păstrate la migrarea de criptare). În „Condiții de eligibilitate” își configurează intervalul minim dintre programări (implicit 5 zile) sau îl dezactivează și poate delega accesul la program fără a acorda acces la programele celorlalți preoți.
- În `/spovedanie/gestionare` vede numele celor programați pe fiecare loc. Programul se modifică doar după „Activează editarea” (calendarul este marcat vizibil ca în editare): sesiuni noi (rămân nepublicate până la confirmare), setări, ștergeri, anularea unei programări sau punerea altui enoriaș pe loc (enoriași asignați lui sau fără duhovnic; intervalul minim nu se aplică). Locurile se actualizează imediat pentru enoriași, dar notificările prin e-mail pleacă doar la „Confirmă modificările”, câte una per enoriaș, după efectul net. Editarea poate fi întreruptă și reluată oricând; la confirmare alege dacă anunță enoriașii asignați despre locurile noi (butonul de trimitere rămâne disponibil până o face).
- În `/spovedanie` vede numele celor programați pe fiecare loc și, din fereastra locului, programează un enoriaș (listă cu numele vizual și numele întreg, cu căutare), schimbă titularul sau anulează programarea. Fără o editare deschisă, modificarea se confirmă imediat și enoriașii afectați sunt notificați; dacă editarea e deschisă, notificarea așteaptă confirmarea ei.
- În timpul spovedaniei folosește „Spovedanie Live” (`/spovedanie/live`): sesiunile zilei, centrate pe ora curentă, cu butoanele Prezent, Absent, Cheamă (clopoțel) și Schimbă enoriaș (alt enoriaș din listă sau un nume extern); anunțurile enoriașilor (întârziere, absență, sosire) apar cu o bulină până sunt confirmate. Ștergerea unei sesiuni cu programări sau anularea unei programări le păstrează ca inactive, vizibile în gestionarea programului și în contul enoriașilor.
- Administratorii nu pot acorda funcții altor preoți; doar developerul poate.
- Preotul își alege o singură dată, în `/corespondenta`, adresa căsuței personale (de exemplu `nume@domeniul-parohiei`); ulterior o poate modifica doar developerul, care configurează și accesul la căsuța comună a parohiei. Fără adresă personală, preotul scrie enoriașilor din căsuța parohiei (dacă este membru). În `/corespondenta` → Setări, preotul își poate redirecționa mesajele externe către o adresă privată (activă după activarea developerului; dezactivarea developerului este prioritară) și poate scrie din acea adresă privată la adresa de redirecționare a platformei, cu destinatarul în subiect (`[ID cont]`, `[ID cont intern]` sau `[adresa@exemplu.ro]`); mesajul pleacă în numele căsuței și apare în Trimise.
