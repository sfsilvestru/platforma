import { postJson } from './post-json';

/** Notificările push în browser: abonare prin service worker și sincronizarea abonamentului cu serverul. */
export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const normalized = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function sameKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return true;
  const expected = keyBytes(publicKey);
  const actual = new Uint8Array(current);
  return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export type SubscribeResult = { ok: true } | { ok: false; error: string };

export async function subscribePush(publicKey: string): Promise<SubscribeResult> {
  if (!pushSupported()) return { ok: false, error: 'Browserul nu permite notificări.' };
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'Notificările au fost refuzate. Le puteți permite din setările telefonului sau ale browserului.' };
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription, publicKey)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    const result = await postJson('/api/notificari', { actiune: 'abonare', abonament: subscription.toJSON() });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  } catch {
    return { ok: false, error: 'Abonarea la notificări nu a reușit. Încercați din nou.' };
  }
}

export async function unsubscribePush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await postJson('/api/notificari', { actiune: 'dezabonare', abonament: subscription.toJSON() });
  await subscription.unsubscribe();
}

/** La fiecare deschidere: abonamentul existent trece la contul autentificat acum (și la cheia VAPID curentă). */
export async function syncPush(publicKey: string): Promise<void> {
  if (!pushSupported() || Notification.permission !== 'granted') return;
  if (sessionStorage.getItem('notificari-sincronizate') === publicKey) return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  if (!sameKey(subscription, publicKey)) {
    await subscribePush(publicKey);
  } else {
    await postJson('/api/notificari', { actiune: 'abonare', abonament: subscription.toJSON() });
  }
  sessionStorage.setItem('notificari-sincronizate', publicKey);
}
