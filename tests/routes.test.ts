import { describe, expect, it } from 'vitest';
import { canAccessSection, isPublicPath, sectionFor } from '../src/lib/permissions/routes';
import { profileTitle } from '../src/lib/permissions/profile';

describe('rute', () => {
  it('doar pagina de autentificare și endpointul de login sunt publice', () => {
    expect(isPublicPath('/')).toBe(true);
    expect(isPublicPath('/api/auth/login')).toBe(true);
    expect(isPublicPath('/api/auth/login/')).toBe(true);
    expect(isPublicPath('/avizier')).toBe(false);
    expect(isPublicPath('/api/auth/logout')).toBe(false);
  });

  it('asociază rutele cu funcția necesară, inclusiv subrutele', () => {
    expect(sectionFor('/avizier')?.requires).toBe('avizier.vizualizare');
    expect(sectionFor('/admin/developer/')?.requires).toBe('dezvoltator.panou');
    expect(sectionFor('/api/developer/functie')?.requires).toBe('dezvoltator.panou');
    expect(sectionFor('/spovedanie/gestionare')?.hidden).toBe(true);
    expect(sectionFor('/spovedanie/live')).toMatchObject({ requires: 'spovedanie.programare', hidden: true });
    expect(sectionFor('/api/spovedanie/rezervare')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil')?.hidden).toBe(true);
    expect(sectionFor('/api/profil/duhovnic')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil/securitate')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/api/profil/parola')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/avizierx')).toBeUndefined();
  });

  it('nota de informare este publică, iar paginile noi sunt protejate', () => {
    expect(isPublicPath('/confidentialitate')).toBe(true);
    expect(isPublicPath('/grupuri')).toBe(false);
    const groups = sectionFor('/grupuri/spovedanie');
    expect(groups && canAccessSection(groups, new Set(['grupuri_sociale.solicitare']))).toBe(true);
    expect(groups && canAccessSection(groups, new Set(['familie.administrare']))).toBe(true);
    expect(groups && canAccessSection(groups, new Set(['spovedanie.programare']))).toBe(false);
    const users = sectionFor('/utilizatori');
    expect(users && canAccessSection(users, new Set(['utilizatori.invitare']))).toBe(true);
    expect(users && canAccessSection(users, new Set(['grupuri.gestionare']))).toBe(false);
    expect(sectionFor('/api/utilizatori/modificare')?.requires).toEqual(['utilizatori.creare_manuala', 'utilizatori.invitare']);
    expect(users && canAccessSection(users, new Set(['avizier.vizualizare']))).toBe(false);
    expect(sectionFor('/grupuri/gestionare')?.requires).toBe('grupuri.gestionare');
    const accounts = sectionFor('/api/utilizatori/cont');
    expect(accounts && canAccessSection(accounts, new Set(['utilizatori.creare_manuala']))).toBe(true);
    expect(accounts && canAccessSection(accounts, new Set(['utilizatori.invitare']))).toBe(true);
    expect(accounts && canAccessSection(accounts, new Set(['grupuri.gestionare']))).toBe(false);
    expect(sectionFor('/api/utilizatori/anunt')?.requires).toBe('utilizatori.invitare');
    expect(sectionFor('/api/profil/date')?.hidden).toBe(true);
    expect(sectionFor('/api/cont/export')).toBeUndefined();
  });

  it('abonamentele: pagina e în meniu, gestionarea este ascunsă și cere funcția proprie', () => {
    expect(sectionFor('/abonamente')).toMatchObject({ requires: 'abonamente.vizualizare' });
    expect(sectionFor('/abonamente')?.hidden).toBeUndefined();
    expect(sectionFor('/abonamente/gestionare')).toMatchObject({ requires: 'abonamente.gestionare', hidden: true });
    expect(sectionFor('/api/abonamente')?.requires).toBe('abonamente.vizualizare');
    expect(sectionFor('/api/abonamente/gestionare')?.requires).toBe('abonamente.gestionare');
  });

  it('cateheza copii: pagina e în meniu, gestionarea cere funcția acordată de developer', () => {
    expect(sectionFor('/cateheza-copii')).toMatchObject({ requires: 'cateheza_copii.vizualizare' });
    expect(sectionFor('/cateheza-copii')?.hidden).toBeUndefined();
    expect(sectionFor('/cateheza-copii/gestionare')).toMatchObject({ requires: 'cateheza_copii.gestionare', hidden: true });
    expect(sectionFor('/api/cateheza-copii')?.requires).toBe('cateheza_copii.vizualizare');
    expect(sectionFor('/api/cateheza-copii/gestionare')?.requires).toBe('cateheza_copii.gestionare');
  });
});

describe('titulatură', () => {
  it('preotul cu titlu de administrator', () => {
    expect(profileTitle({ role: 'preot', is_admin: true }, 0)).toBe('Preot · Administrator');
  });

  it('enoriașul devine automat moderator când are funcții acordate', () => {
    expect(profileTitle({ role: 'enorias', is_admin: false }, 0)).toBe('Enoriaș');
    expect(profileTitle({ role: 'enorias', is_admin: false }, 2)).toBe('Enoriaș · Moderator');
  });

  it('preotul fără titlu rămâne preot', () => {
    expect(profileTitle({ role: 'preot', is_admin: false }, 3)).toBe('Preot');
  });
});
