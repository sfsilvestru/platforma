import { renderEmail } from '../email/templates';
import { deliverPushQuietly } from '../push/service';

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

const NOTIFICATION_BATCH = 20;

interface ClaimedNotification {
  notification_kind: ConfessionNotificationKind;
  was_cancelled: boolean;
  was_added: boolean;
  was_moved: boolean;
  recipient_email: string | null;
}

export type NotificationBatchResult =
  | 'neconfigurat'
  | { error: { code?: string } }
  | { sent: number; failed: number; skipped: number; remaining: number };

/** Trimite un lot din coada notificărilor preotului (sesiunea gestionarului): e-mail și push; restul rămâne în coadă. */
export async function sendConfessionNotifications(locals: App.Locals, origin: string, priest: string): Promise<NotificationBatchResult> {
  const emailReady = locals.personalData !== null && (await locals.email.isConfigured());
  if (!emailReady && !locals.push) return 'neconfigurat';
  const { data, error } = await locals.supabase.rpc('claim_confession_notifications', {
    p_priest_key: priest,
    p_limit: NOTIFICATION_BATCH,
  });
  if (error) return { error };
  const link = confessionLink(origin);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of (data ?? []) as ClaimedNotification[]) {
    if (!row.recipient_email || !emailReady || !locals.personalData) {
      skipped += 1;
      continue;
    }
    try {
      await locals.email.send({
        to: await locals.personalData.open('email', row.recipient_email),
        ...confessionNotificationEmail(link, {
          kind: row.notification_kind,
          cancelled: row.was_cancelled,
          added: row.was_added,
          moved: row.was_moved,
        }),
        tags: ['programare'],
      });
      sent += 1;
    } catch (sendError) {
      failed += 1;
      console.error('Notificarea programării nu a putut fi trimisă', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
    }
  }
  await deliverPushQuietly(locals);
  const state = await locals.supabase.rpc('confession_edit_state', { p_priest_key: priest });
  const remaining = Number((state.data as { queued_notifications: number }[] | null)?.[0]?.queued_notifications ?? 0);
  return { sent, failed, skipped, remaining };
}
