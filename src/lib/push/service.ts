import type { SupabaseClient } from '@supabase/supabase-js';
import type { PersonalDataCipher } from '../personal-data/cipher';
import { sendWebPush, type PushOptions, type PushSubscriptionData, type VapidKeys } from './webpush';

export type PushTopic = 'chemare' | 'spovedanie' | 'solicitare' | 'cateheza';

/** Textul de pe ecranul blocat este mereu neutru; detaliile se văd doar în platformă. */
export const NEUTRAL_NOTIFICATION = { title: 'Sf. Silvestru', body: 'Aveți o notificare nouă.' } as const;

const TOPICS: Record<PushTopic, PushOptions & { url: string }> = {
  chemare: { url: '/spovedanie/live', ttlSeconds: 600, urgency: 'high', topic: 'chemare' },
  spovedanie: { url: '/spovedanie', ttlSeconds: 2 * 86400, urgency: 'normal', topic: 'spovedanie' },
  solicitare: { url: '/spovedanie?solicitari=1', ttlSeconds: 2 * 86400, urgency: 'normal', topic: 'solicitare' },
  cateheza: { url: '/cateheza-copii', ttlSeconds: 2 * 86400, urgency: 'normal', topic: 'cateheza' },
};

export function pushPayload(topic: PushTopic): string {
  return JSON.stringify({ ...NEUTRAL_NOTIFICATION, url: TOPICS[topic].url, tag: topic });
}

export interface PushDeliveryResult {
  sent: number;
  failed: number;
  expired: number;
}

export interface PushService {
  /** Cheia publică VAPID, folosită de browser la abonare. */
  readonly publicKey: string;
  /** Trimite mesajele produse de acțiunile utilizatorului curent (coada `push_outbox`). */
  deliverPending(): Promise<PushDeliveryResult>;
}

interface ClaimedPush {
  subscription_id: string;
  subscription: string;
  topic: PushTopic;
}

const BATCH = 50;
const MAX_BATCHES = 4;

export function createPushService(
  supabase: SupabaseClient,
  personalData: PersonalDataCipher,
  vapid: VapidKeys,
  fetcher: typeof fetch = fetch,
): PushService {
  return {
    publicKey: vapid.publicKey,
    async deliverPending() {
      const result: PushDeliveryResult = { sent: 0, failed: 0, expired: 0 };
      for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
        const { data, error } = await supabase.rpc('claim_push_messages', { p_limit: BATCH });
        if (error) throw new Error('Mesajele push nu au putut fi preluate.');
        const rows = (data ?? []) as ClaimedPush[];
        if (rows.length === 0) break;
        const expired: string[] = [];
        await Promise.all(rows.map(async (row) => {
          try {
            const subscription = JSON.parse(await personalData.open('push_subscription', row.subscription)) as PushSubscriptionData;
            const outcome = await sendWebPush(subscription, pushPayload(row.topic), vapid, TOPICS[row.topic], fetcher);
            if (outcome === 'trimis') result.sent += 1;
            else if (outcome === 'expirat') {
              result.expired += 1;
              expired.push(row.subscription_id);
            } else result.failed += 1;
          } catch {
            result.failed += 1;
          }
        }));
        if (expired.length > 0) await supabase.rpc('forget_push_subscriptions', { p_ids: expired });
        if (rows.length < BATCH) break;
      }
      if (result.failed > 0) console.error('Unele notificări push nu au putut fi trimise', { failed: result.failed });
      return result;
    },
  };
}

/** Trimiterea nu blochează acțiunea care a produs-o: erorile se jurnalizează fără date personale. */
export async function deliverPushQuietly(locals: App.Locals): Promise<void> {
  try {
    await locals.push?.deliverPending();
  } catch (error) {
    console.error('Notificările push nu au putut fi trimise', { message: error instanceof Error ? error.message : 'necunoscut' });
  }
}
