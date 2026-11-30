import type { FunctionKey } from './catalog';

export interface Section {
  href: string;
  label: string;
  requires: FunctionKey;
  /** Secțiunile ascunse nu apar în navigație și răspund cu 404 fără funcția necesară. */
  hidden?: boolean;
}

export const SECTIONS: readonly Section[] = [
  { href: '/spovedanie/gestionare', label: 'Gestionare spovedanie', requires: 'spovedanie.programare', hidden: true },
  { href: '/api/spovedanie', label: 'API spovedanie', requires: 'spovedanie.programare', hidden: true },
  { href: '/api/profil', label: 'API profil', requires: 'spovedanie.programare', hidden: true },
  { href: '/avizier', label: 'Avizier', requires: 'avizier.vizualizare' },
  { href: '/spovedanie', label: 'Programator spovedanie', requires: 'spovedanie.programare' },
  { href: '/profil', label: 'Profil', requires: 'spovedanie.programare', hidden: true },
  { href: '/cateheza-copii', label: 'Cateheza copii', requires: 'cateheza_copii.vizualizare' },
  { href: '/cateheza-adulti', label: 'Cateheza adulți', requires: 'cateheza_adulti.vizualizare' },
  { href: '/pomelnic', label: 'Formulare pomelnic', requires: 'pomelnic.trimitere' },
  { href: '/admin/developer', label: 'Developer', requires: 'dezvoltator.panou', hidden: true },
  { href: '/api/developer', label: 'API developer', requires: 'dezvoltator.panou', hidden: true },
  { href: '/api/utilizatori/creare', label: 'Creare utilizator', requires: 'utilizatori.creare_manuala', hidden: true },
  { href: '/api/utilizatori/invitatie', label: 'Invitație', requires: 'utilizatori.invitare', hidden: true },
  { href: '/api/utilizatori/invitatie-revocare', label: 'Revocare invitație', requires: 'utilizatori.invitare', hidden: true },
];

/** Rutele accesibile fără autentificare. Orice altă rută cere un utilizator activ. */
export const PUBLIC_PATHS: readonly string[] = ['/', '/api/auth/login', '/invitatie', '/api/invitatie/accepta'];

export const HOME_AFTER_LOGIN = '/avizier';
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
