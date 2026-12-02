import { renderEmail } from '../email/templates';

export type ConfessionNotificationKind = 'modificare' | 'locuri_noi';

export interface ConfessionNotification {
  kind: ConfessionNotificationKind;
  cancelled: boolean;
  added: boolean;
  moved: boolean;
}

export function confessionLink(origin: string): string {
  return `${origin}/spovedanie`;
}

// Fără ore, preot sau alte detalii despre spovedanie: acestea se văd doar în platformă.
export function confessionNotificationEmail(link: string, notification: ConfessionNotification) {
  if (notification.kind === 'locuri_noi') {
    return renderEmail({
      subject: 'Locuri noi pentru programări – Parohia Sfântul Silvestru',
      paragraphs: [
        'Au fost publicate locuri noi pentru programări.',
        'Le puteți vedea și rezerva în platformă.',
      ],
      action: { label: 'Vezi programul', url: link },
    });
  }
  const paragraphs = [
    notification.cancelled ? 'O programare a dumneavoastră a fost anulată de preot.' : null,
    notification.added ? 'Preotul v-a programat într-un interval nou.' : null,
    notification.moved ? 'Ora unei programări a dumneavoastră a fost modificată.' : null,
  ].filter((paragraph): paragraph is string => paragraph !== null);
  return renderEmail({
    subject: 'Programare modificată – Parohia Sfântul Silvestru',
    paragraphs: [...paragraphs, 'Detaliile se găsesc în platformă, la „Programările mele”.'],
    action: { label: 'Vezi programările', url: link },
  });
}

/** Acceptă „Nume · ID 42” (opțiunea din listă) sau doar ID-ul contului. */
export function parseAccountChoice(raw: string): number | null {
  const value = raw.trim();
  const digits = /^\d{1,12}$/.test(value) ? value : /·\s*ID\s+(\d{1,12})$/.exec(value)?.[1];
  const account = Number(digits);
  return digits && Number.isSafeInteger(account) && account > 0 ? account : null;
}
