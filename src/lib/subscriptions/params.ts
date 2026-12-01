import { jsonResponse, personalDataUnavailableResponse } from '../http';
import type { PersonalDataCipher } from '../personal-data/cipher';
import { parseCopies, parseDelivery } from './index';

/** Parametrii RPC pentru exemplare și livrare; adresa ajunge în baza de date doar criptată. */
export async function deliveryParams(
  body: Record<string, unknown>,
  cipher: PersonalDataCipher | null,
): Promise<{ ok: true; params: { p_copies: number; p_delivery: string; p_address: string | null } } | { ok: false; response: Response }> {
  const copies = parseCopies(body.copies ?? 1);
  if (!copies.ok) return { ok: false, response: jsonResponse({ error: copies.error }, 400) };
  const delivery = parseDelivery(body.delivery, body.address);
  if (!delivery.ok) return { ok: false, response: jsonResponse({ error: delivery.error }, 400) };
  let address: string | null = null;
  if (delivery.value.address !== null) {
    if (!cipher) return { ok: false, response: personalDataUnavailableResponse() };
    address = await cipher.seal('address', delivery.value.address);
  }
  return { ok: true, params: { p_copies: copies.value, p_delivery: delivery.value.delivery, p_address: address } };
}
