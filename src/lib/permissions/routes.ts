import type { FunctionKey } from './catalog';

export interface Section {
  href: string;
  label: string;
  /** Funcția necesară sau o listă de funcții, dintre care este suficientă oricare. */
  requires: FunctionKey | readonly FunctionKey[];
  /** Secțiunile ascunse nu apar în navigație și răspund cu 404 fără funcția necesară. */
  hidden?: boolean;
}

const USERS_PAGE_FUNCTIONS: readonly FunctionKey[] = [
  'utilizatori.invitare',
  'utilizatori.creare_manuala',
  'familie.acordare',
  'grupuri.aprobare',
  'utilizatori.stergere',
];
const GROUPS_FUNCTIONS: readonly FunctionKey[] = ['familie.administrare', 'grupuri_sociale.solicitare'];
const USER_CREATION_FUNCTIONS: readonly FunctionKey[] = ['utilizatori.creare_manuala', 'utilizatori.invitare'];

export const SECTIONS: readonly Section[] = [
  { href: '/spovedanie/gestionare', label: 'Gestionare spovedanie', requires: 'spovedanie.programare', hidden: true },
  { href: '/spovedanie/live', label: 'Spovedanie Live', requires: 'spovedanie.programare', hidden: true },
  { href: '/api/spovedanie', label: 'API spovedanie', requires: 'spovedanie.programare', hidden: true },
  { href: '/api/profil', label: 'API profil', requires: 'spovedanie.programare', hidden: true },
  { href: '/avizier', label: 'Avizier', requires: 'avizier.vizualizare' },
  { href: '/spovedanie', label: 'Programator spovedanie', requires: 'spovedanie.programare' },
  { href: '/profil', label: 'Profil', requires: 'spovedanie.programare', hidden: true },
  { href: '/cateheza-copii/gestionare', label: 'Gestionare cateheză copii', requires: 'cateheza_copii.gestionare', hidden: true },
  { href: '/api/cateheza-copii/gestionare', label: 'API gestionare cateheză copii', requires: 'cateheza_copii.gestionare', hidden: true },
  { href: '/api/cateheza-copii', label: 'API cateheză copii', requires: 'cateheza_copii.vizualizare', hidden: true },
  { href: '/cateheza-copii', label: 'Cateheza copii', requires: 'cateheza_copii.vizualizare' },
  { href: '/cateheza-adulti', label: 'Cateheza adulți', requires: 'cateheza_adulti.vizualizare' },
  { href: '/pomelnic', label: 'Formulare pomelnic', requires: 'pomelnic.trimitere' },
  { href: '/abonamente/gestionare', label: 'Gestionare abonamente', requires: 'abonamente.gestionare', hidden: true },
  { href: '/api/abonamente/gestionare', label: 'API gestionare abonamente', requires: 'abonamente.gestionare', hidden: true },
  { href: '/api/abonamente', label: 'API abonamente', requires: 'abonamente.vizualizare', hidden: true },
  { href: '/abonamente', label: 'Abonamente', requires: 'abonamente.vizualizare' },
  { href: '/corespondenta', label: 'Corespondență', requires: 'corespondenta.mesaje' },
  { href: '/api/corespondenta', label: 'API corespondență', requires: 'corespondenta.mesaje', hidden: true },
  { href: '/grupuri/gestionare', label: 'Familii și grupuri sociale', requires: 'grupuri.gestionare', hidden: true },
  { href: '/api/grupuri/gestionare', label: 'API administrare globală grupuri', requires: 'grupuri.gestionare', hidden: true },
  { href: '/grupuri', label: 'Familie și grup social', requires: [...GROUPS_FUNCTIONS, 'grupuri.gestionare'] },
  { href: '/api/grupuri/cereri', label: 'API cereri grupuri', requires: GROUPS_FUNCTIONS, hidden: true },
  { href: '/api/grupuri', label: 'API grupuri', requires: GROUPS_FUNCTIONS, hidden: true },
  { href: '/utilizatori', label: 'Utilizatori', requires: USERS_PAGE_FUNCTIONS },
  { href: '/admin/developer', label: 'Developer', requires: 'dezvoltator.panou', hidden: true },
  { href: '/api/developer/calendar-preot', label: 'Administrare calendare spovedanie', requires: 'dezvoltator.spovedanie', hidden: true },
  { href: '/api/developer', label: 'API developer', requires: 'dezvoltator.panou', hidden: true },
  { href: '/api/utilizatori/creare', label: 'Creare utilizator', requires: 'utilizatori.creare_manuala', hidden: true },
  { href: '/api/utilizatori/invitatie', label: 'Invitație', requires: 'utilizatori.invitare', hidden: true },
  { href: '/api/utilizatori/inrolare', label: 'Înrolare', requires: 'utilizatori.invitare', hidden: true },
  { href: '/api/utilizatori/anunt', label: 'Anunț cont creat', requires: 'utilizatori.invitare', hidden: true },
  { href: '/api/utilizatori/cont', label: 'Administrare conturi', requires: USER_CREATION_FUNCTIONS, hidden: true },
  { href: '/api/utilizatori/invitatie-revocare', label: 'Revocare invitație', requires: 'utilizatori.invitare', hidden: true },
  { href: '/api/utilizatori/administratori-familie', label: 'Administratori familie', requires: 'familie.acordare', hidden: true },
  { href: '/api/utilizatori/aprobari', label: 'Aprobări grupuri', requires: 'grupuri.aprobare', hidden: true },
  { href: '/api/utilizatori/stergere', label: 'Ștergere conturi', requires: 'utilizatori.stergere', hidden: true },
];

/** Rutele accesibile fără autentificare. Orice altă rută cere un utilizator activ. */
export const PUBLIC_PATHS: readonly string[] = ['/', '/api/auth/login', '/invitatie', '/api/invitatie/accepta', '/confidentialitate'];

export const HOME_AFTER_LOGIN = '/bun-venit';
export const DEVELOPER_HOME = '/admin/developer';

/** În modul doar citire sunt permise numai cereri de citire și ieșirea din cont. */
export function isAllowedWhenReadOnly(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  return m === 'GET' || m === 'HEAD' || normalizePath(pathname) === '/api/auth/logout';
}

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.includes(normalizePath(pathname));
}

export function sectionFor(pathname: string): Section | undefined {
  const path = normalizePath(pathname);
  return SECTIONS.find((s) => matches(path, s.href));
}

export function requiredFunctions(section: Section): readonly FunctionKey[] {
  return typeof section.requires === 'string' ? [section.requires] : section.requires;
}

export function canAccessSection(section: Section, functions: ReadonlySet<string>): boolean {
  return requiredFunctions(section).some((key) => functions.has(key));
}
