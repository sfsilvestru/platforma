import { describe, expect, it } from 'vitest';
import { isPublicPath, sectionFor } from '../src/lib/permissions/routes';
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
    expect(sectionFor('/api/spovedanie/rezervare')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil')?.hidden).toBe(true);
    expect(sectionFor('/api/profil/duhovnic')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/profil/securitate')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/api/profil/parola')?.requires).toBe('spovedanie.programare');
    expect(sectionFor('/avizierx')).toBeUndefined();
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
