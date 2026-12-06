/**
 * Catalogul canonic al funcțiilor platformei.
 * Orice funcție nouă se adaugă aici, într-o migrare (`public.app_functions`) și în docs/permisiuni/.
 * Testul tests/permissions-catalog.test.ts verifică sincronizarea.
 */

export type FunctionKind = 'baza' | 'moderare' | 'administrare' | 'dezvoltare';
export type FunctionStatus = 'activ' | 'planificat';

export interface AppFunction {
  key: string;
  title: string;
  section: string;
  kind: FunctionKind;
  status: FunctionStatus;
  /** `false`: nu este implicită pentru administratori, se acordă doar explicit de developer (`app_functions.admin_implicit`). */
  adminImplicit?: boolean;
}

export const FUNCTION_KINDS: Record<FunctionKind, string> = {
  baza: 'Bază – disponibilă oricărui utilizator activ',
  moderare: 'Moderare – acordată explicit; implicită pentru administratori',
  administrare: 'Administrare – implicită pentru administratori; acordată explicit doar de developer',
  dezvoltare: 'Dezvoltare – exclusiv developer',
};

export const APP_FUNCTIONS = [
  { key: 'avizier.vizualizare', title: 'Vizualizare avizier și program liturgic', section: 'Avizier', kind: 'baza', status: 'planificat' },
  { key: 'spovedanie.programare', title: 'Programare la spovedanie', section: 'Programator spovedanie', kind: 'baza', status: 'activ' },
  { key: 'cateheza_copii.vizualizare', title: 'Acces la Cateheza copii', section: 'Cateheza copii', kind: 'baza', status: 'activ' },
  { key: 'cateheza_adulti.vizualizare', title: 'Acces la Cateheza adulți', section: 'Cateheza adulți', kind: 'baza', status: 'planificat' },
  { key: 'pomelnic.trimitere', title: 'Trimitere formular pomelnic', section: 'Formulare pomelnic', kind: 'baza', status: 'planificat' },
  { key: 'grupuri_sociale.solicitare', title: 'Solicitare și administrare grupuri sociale', section: 'Grupuri', kind: 'baza', status: 'activ' },
  { key: 'abonamente.vizualizare', title: 'Abonamente proprii și situația plăților', section: 'Abonamente', kind: 'baza', status: 'activ' },
  { key: 'corespondenta.mesaje', title: 'Mesaje interne cu preoții și căsuțele de e-mail asignate', section: 'Corespondență', kind: 'baza', status: 'activ' },

  { key: 'avizier.anunturi_gestionare', title: 'Publicare, editare și fixare anunțuri', section: 'Avizier', kind: 'moderare', status: 'planificat' },
  { key: 'program.editare', title: 'Editare program liturgic (manual, calendar, import foto)', section: 'Program liturgic', kind: 'moderare', status: 'planificat' },
  { key: 'spovedanie.gestionare', title: 'Gestionare intervale de spovedanie', section: 'Programator spovedanie', kind: 'moderare', status: 'activ' },
  { key: 'cateheza.gestionare', title: 'Gestionare conținut cateheze', section: 'Cateheze', kind: 'moderare', status: 'planificat' },
  { key: 'pomelnic.gestionare', title: 'Vizualizare și procesare pomelnice', section: 'Formulare pomelnic', kind: 'moderare', status: 'planificat' },
  { key: 'utilizatori.creare_manuala', title: 'Creare manuală de conturi', section: 'Utilizatori', kind: 'moderare', status: 'activ' },
  { key: 'familie.administrare', title: 'Administrare familie (membri existenți și conturi noi)', section: 'Grupuri', kind: 'moderare', status: 'activ' },
  { key: 'abonamente.gestionare', title: 'Gestionare servicii cu abonare, abonați și plăți', section: 'Abonamente', kind: 'moderare', status: 'activ' },

  { key: 'utilizatori.invitare', title: 'Invitare utilizatori prin e-mail', section: 'Utilizatori', kind: 'administrare', status: 'activ' },
  { key: 'privilegii.delegare_moderare', title: 'Delegare funcții de moderare către enoriași', section: 'Privilegii', kind: 'administrare', status: 'planificat' },
  { key: 'familie.acordare', title: 'Acordarea dreptului de administrare a familiei', section: 'Grupuri', kind: 'administrare', status: 'activ' },
  { key: 'grupuri.aprobare', title: 'Aprobare grupuri sociale și membri', section: 'Grupuri', kind: 'administrare', status: 'activ' },
  { key: 'grupuri.gestionare', title: 'Administrare globală familie și grupuri sociale', section: 'Grupuri', kind: 'administrare', status: 'activ', adminImplicit: false },
  { key: 'utilizatori.stergere', title: 'Procesarea cererilor de ștergere a conturilor', section: 'Utilizatori', kind: 'administrare', status: 'activ' },
  { key: 'corespondenta.anunturi', title: 'Anunțuri către toți enoriașii (intern și prin e-mail)', section: 'Corespondență', kind: 'administrare', status: 'activ' },
  { key: 'cateheza_copii.gestionare', title: 'Gestionare cateheză copii: programe, întâlniri, înscrieri', section: 'Cateheza copii', kind: 'administrare', status: 'activ', adminImplicit: false },

  { key: 'dezvoltator.panou', title: 'Acces la panoul /admin/developer', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.privilegii', title: 'Matrice utilizatori × funcții, rol de bază și titlu de administrator', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.spovedanie', title: 'Administrare calendare și istoric spovedanie', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.functii', title: 'Activare și dezactivare globală a funcțiilor', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.componente', title: 'Afișarea sau ascunderea globală a componentelor vizuale', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.corespondenta', title: 'Configurare corespondență: domeniu, căsuțe, membri, redirecționări, șabloane', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
  { key: 'dezvoltator.continut', title: 'Aspect și conținut: texte editabile ale platformei', section: 'Dezvoltare', kind: 'dezvoltare', status: 'activ' },
] as const satisfies readonly AppFunction[];

export type FunctionKey = (typeof APP_FUNCTIONS)[number]['key'];

export const GRANTABLE_KINDS: readonly FunctionKind[] = ['moderare', 'administrare'];

export function getFunction(key: string): AppFunction | undefined {
  return APP_FUNCTIONS.find((f) => f.key === key);
}

export function isAdminImplicit(fn: AppFunction): boolean {
  return GRANTABLE_KINDS.includes(fn.kind) && fn.adminImplicit !== false;
}
