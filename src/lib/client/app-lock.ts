import { isStandalone } from './push';

/** După atâta timp în fundal, aplicația cere din nou deblocarea (sau autentificarea, fără blocare de ecran). */
const LOCK_AFTER_HIDDEN_MS = 30_000;
// Mesajul notificării atinse poate sosi imediat după revenirea în față; blocarea îl așteaptă puțin.
const LOCK_DELAY_MS = 600;
// Service workerul reține aici pagina ultimei notificări atinse (pentru când mesajul direct nu ajunge).
const NOTIFICATION_CACHE = 'notificari';
const NOTIFICATION_TARGET = '/__tinta-notificare';
const NOTIFICATION_TARGET_MAX_AGE_MS = 60_000;

let lockMode: string | undefined;
let hiddenAt = 0;
let lockTimer: number | undefined;
let pendingTarget: string | null = null;

function lockDue(): boolean {
  return (lockMode === 'cheie' || lockMode === 'login') && hiddenAt > 0 && Date.now() - hiddenAt >= LOCK_AFTER_HIDDEN_MS;
}

function localTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = new URL(raw, location.origin);
  return url.origin === location.origin ? `${url.pathname}${url.search}` : null;
}

async function recentNotificationTarget(): Promise<string | null> {
  try {
    const cache = await caches.open(NOTIFICATION_CACHE);
    const response = await cache.match(NOTIFICATION_TARGET);
    if (!response) return null;
    await cache.delete(NOTIFICATION_TARGET);
    const { url, at } = (await response.json()) as { url?: unknown; at?: unknown };
    return typeof at === 'number' && Date.now() - at < NOTIFICATION_TARGET_MAX_AGE_MS ? localTarget(url) : null;
  } catch {
    return null;
  }
}

async function lockNow() {
  const target = pendingTarget ?? (await recentNotificationTarget()) ?? `${location.pathname}${location.search}`;
  if (lockMode === 'login') {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    location.replace('/');
  } else {
    location.replace(`/deblocare?inapoi=${encodeURIComponent(target)}`);
  }
}

function scheduleLock() {
  lockTimer ??= window.setTimeout(() => void lockNow(), LOCK_DELAY_MS);
}

/** Deschide pagina unei notificări atinse; dacă aplicația trebuie deblocată, pagina se deschide după deblocare. */
export function openFromNotification(raw: string): void {
  const target = localTarget(raw);
  if (!target) return;
  if (lockTimer !== undefined || lockDue()) {
    pendingTarget = target;
    scheduleLock();
    return;
  }
  location.assign(target);
}

export function watchAppLock(mode: string | undefined): void {
  if (location.pathname === '/deblocare' || location.pathname.startsWith('/deblocare/')) return;
  const here = `${location.pathname}${location.search}`;

  if (mode === 'nesetat' && isStandalone()) {
    location.replace(`/deblocare/configurare?inapoi=${encodeURIComponent(here)}`);
    return;
  }
  if (mode !== 'cheie' && mode !== 'login') return;
  lockMode = mode;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
    } else if (lockDue()) {
      scheduleLock();
    } else {
      hiddenAt = 0;
    }
  });
  // Pagina restaurată din memoria browserului (înapoi/înainte) nu trece prin server.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && lockDue()) scheduleLock();
  });
}
