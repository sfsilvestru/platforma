import { RealtimeClient, type RealtimeChannel } from '@supabase/realtime-js';
import { postJson } from './post-json';

/** Semnalele live: canalul anunță doar că programul s-a schimbat; datele se citesc tot prin API-ul platformei. */
export interface LiveUpdatesOptions {
  onChange(): void;
  onStatus?(connected: boolean): void;
  /** Cât rămâne deschisă conexiunea cu pagina în fundal (implicit un minut; preoții o țin mai mult). */
  backgroundMs?: number;
}

const REFRESH_MARGIN_MS = 2 * 60_000;
// Mai multe modificări apropiate (de ex. o salvare în lot) produc o singură reîncărcare.
const CHANGE_DEBOUNCE_MS = 300;
const BACKGROUND_DISCONNECT_MS = 60_000;

export function connectConfessionLive(options: LiveUpdatesOptions): boolean {
  const config = document.querySelector<HTMLElement>('[data-realtime]');
  const url = config?.dataset.url;
  const apiKey = config?.dataset.key;
  const priest = config?.dataset.priest;
  if (!url || !apiKey || !priest || typeof WebSocket === 'undefined') return false;

  let token: { value: string; expiresAt: number; topic: string } | null = null;
  let channel: RealtimeChannel | null = null;
  let changeTimer: number | undefined;

  async function accessToken(): Promise<string | null> {
    if (token && token.expiresAt - Date.now() > REFRESH_MARGIN_MS) return token.value;
    const result = await postJson('/api/spovedanie/realtime', { preot: priest });
    if (!result.ok || typeof result.data.token !== 'string' || typeof result.data.canal !== 'string') return null;
    token = { value: result.data.token, expiresAt: Number(result.data.expiresAt), topic: result.data.canal };
    return token.value;
  }

  const client = new RealtimeClient(`${url.replace(/\/$/, '')}/realtime/v1`, { params: { apikey: apiKey }, accessToken });

  function changed() {
    if (changeTimer !== undefined) window.clearTimeout(changeTimer);
    changeTimer = window.setTimeout(() => {
      changeTimer = undefined;
      options.onChange();
    }, CHANGE_DEBOUNCE_MS);
  }

  async function start() {
    if (channel) return;
    if (!(await accessToken()) || !token) {
      options.onStatus?.(false);
      return;
    }
    const current = client.channel(token.topic, { config: { private: true } });
    channel = current;
    current.on('broadcast', { event: 'schimbare' }, changed).subscribe((status) => {
      if (channel !== current) return;
      const connected = status === 'SUBSCRIBED';
      options.onStatus?.(connected);
      // Modificările făcute cât conexiunea a lipsit se recuperează la (re)conectare.
      if (connected) changed();
    });
  }

  function stop() {
    if (channel) void client.removeChannel(channel);
    channel = null;
    client.disconnect();
    options.onStatus?.(false);
  }

  // După un timp în fundal conexiunea se închide (limita de conexiuni simultane a proiectului).
  let backgroundTimer: number | undefined;
  document.addEventListener('visibilitychange', () => {
    if (backgroundTimer !== undefined) window.clearTimeout(backgroundTimer);
    backgroundTimer = undefined;
    if (document.hidden) backgroundTimer = window.setTimeout(stop, options.backgroundMs ?? BACKGROUND_DISCONNECT_MS);
    else void start();
  });
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void start();
  });
  void start();
  return true;
}
