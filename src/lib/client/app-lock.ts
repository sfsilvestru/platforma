import { isStandalone } from './push';

/** După atâta timp în fundal, aplicația cere din nou deblocarea (sau autentificarea, fără blocare de ecran). */
const LOCK_AFTER_HIDDEN_MS = 30_000;

export function watchAppLock(mode: string | undefined): void {
  if (location.pathname === '/deblocare' || location.pathname.startsWith('/deblocare/')) return;
  const here = `${location.pathname}${location.search}`;

  if (mode === 'nesetat' && isStandalone()) {
    location.replace(`/deblocare/configurare?inapoi=${encodeURIComponent(here)}`);
    return;
  }
  if (mode !== 'cheie' && mode !== 'login') return;

  let hiddenAt = 0;
  const lockNow = async () => {
    if (mode === 'login') {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
      location.replace('/');
    } else {
      location.replace(`/deblocare?inapoi=${encodeURIComponent(here)}`);
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
    } else if (hiddenAt && Date.now() - hiddenAt >= LOCK_AFTER_HIDDEN_MS) {
      void lockNow();
    }
  });
  // Pagina restaurată din memoria browserului (înapoi/înainte) nu trece prin server.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && hiddenAt && Date.now() - hiddenAt >= LOCK_AFTER_HIDDEN_MS) void lockNow();
  });
}
