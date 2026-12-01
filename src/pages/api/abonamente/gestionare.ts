import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';
import {
  MAX_AMOUNT_CENTS,
  parseDate,
  parseMonth,
  parseMoney,
  parsePaymentMethod,
  parsePaymentPeriods,
  parseServiceInput,
  subscriptionConfirmedEmail,
  subscriptionReminderEmail,
  subscriptionsLink,
} from '../../../lib/subscriptions';
import { deliveryParams } from '../../../lib/subscriptions/params';
import { parseAccountId } from '../../../lib/users/validation';

type Locals = App.Locals;

/** Notificare neesențială: eșecul nu anulează operația. Adresa se decriptează doar pentru furnizorul de e-mail. */
async function notify(locals: Locals, sealedEmail: unknown, message: ReturnType<typeof subscriptionConfirmedEmail>, tag: string): Promise<boolean> {
  if (typeof sealedEmail !== 'string' || !locals.personalData) return false;
  try {
    if (!(await locals.email.isConfigured())) return false;
    await locals.email.send({ to: await locals.personalData.open('email', sealedEmail), ...message, tags: [tag] });
    return true;
  } catch (error) {
    console.error('Notificarea abonamentului nu a putut fi trimisă', { message: error instanceof Error ? error.message : 'necunoscut' });
    return false;
  }
}

/** Gestionarea serviciilor cu abonare (`abonamente.gestionare`). Regulile sunt aplicate în baza de date. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { supabase } = locals;

  switch (body.action) {
    case 'serviciu': {
      if (body.serviceId !== undefined && body.serviceId !== null && !isUuid(body.serviceId)) {
        return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      }
      const input = parseServiceInput(body);
      if (!input.ok) return jsonResponse({ error: input.error }, 400);
      const { data, error } = await supabase.rpc('save_subscription_service', {
        p_service: body.serviceId ?? null,
        p_name: input.value.name,
        p_description: input.value.description,
        p_period: input.value.period,
        p_price_cents: input.value.priceCents,
        p_home_delivery: input.value.homeDelivery,
        p_is_active: input.value.isActive,
      });
      if (error?.code === '23505') return jsonResponse({ error: 'Există deja un serviciu cu acest nume.' }, 409);
      if (error?.code === '23514') return jsonResponse({ error: 'Perioada de plată nu se poate schimba după ce serviciul are abonați.' }, 409);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true, serviceId: data });
    }

    case 'aproba': {
      if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const month = parseMonth(body.startMonth);
      if (!month.ok) return jsonResponse({ error: month.error }, 400);
      const { data, error } = await supabase.rpc('approve_subscription', { p_subscription: body.subscriptionId, p_starts_on: month.value });
      if (error?.code === '22023') return jsonResponse({ error: 'Cererea nu mai este în așteptare sau luna de început nu este permisă.' }, 409);
      if (error) return rpcErrorResponse(error);
      const emailSent = await notify(locals, data, subscriptionConfirmedEmail(subscriptionsLink(url.origin)), 'abonament');
      return jsonResponse({ ok: true, emailSent });
    }

    case 'aboneaza': {
      if (!isUuid(body.serviceId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const account = parseAccountId(body.accountId);
      if (!account.ok) return jsonResponse({ error: account.error }, 400);
      const month = parseMonth(body.startMonth);
      if (!month.ok) return jsonResponse({ error: month.error }, 400);
      const details = await deliveryParams(body, locals.personalData);
      if (!details.ok) return details.response;
      const { data, error } = await supabase.rpc('create_subscription_for_account', {
        p_service: body.serviceId,
        p_account_id: account.value,
        ...details.params,
        p_starts_on: month.value,
      });
      if (error?.code === '23505') return jsonResponse({ error: 'Persoana are deja o cerere sau un abonament activ la acest serviciu.' }, 409);
      if (error?.code === '22023') {
        return jsonResponse({ error: 'ID-ul nu aparține unui cont activ, luna nu este permisă sau serviciul nu acceptă abonări/livrarea aleasă.' }, 400);
      }
      if (error) return rpcErrorResponse(error);
      const created = (data as { subscription_id: string; email: string | null }[] | null)?.[0];
      const emailSent = await notify(locals, created?.email, subscriptionConfirmedEmail(subscriptionsLink(url.origin)), 'abonament');
      return jsonResponse({ ok: true, emailSent });
    }

    case 'respinge': {
      if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('delete_subscription_request', { p_subscription: body.subscriptionId });
      if (error?.code === '22023') return jsonResponse({ error: 'Cererea a fost deja confirmată.' }, 409);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'detalii': {
      if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const details = await deliveryParams(body, locals.personalData);
      if (!details.ok) return details.response;
      const { error } = await supabase.rpc('update_subscription_details', { p_subscription: body.subscriptionId, ...details.params });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'plata': {
      if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const periods = parsePaymentPeriods(body.periods);
      if (!periods.ok) return jsonResponse({ error: periods.error }, 400);
      const amount = parseMoney(body.amount, MAX_AMOUNT_CENTS);
      if (!amount.ok) return jsonResponse({ error: amount.error }, 400);
      const method = parsePaymentMethod(body.method);
      if (!method.ok) return jsonResponse({ error: method.error }, 400);
      const paidOn = parseDate(body.paidOn);
      if (!paidOn.ok) return jsonResponse({ error: paidOn.error }, 400);
      const { error } = await supabase.rpc('record_subscription_payment', {
        p_subscription: body.subscriptionId,
        p_periods: periods.value,
        p_amount_cents: amount.value,
        p_method: method.value,
        p_paid_on: paidOn.value,
      });
      if (error?.code === '23514') return jsonResponse({ error: 'Plata depășește perioada abonamentului încheiat.' }, 409);
      if (error?.code === '22023') return jsonResponse({ error: 'Plata nu poate fi înregistrată (abonament neconfirmat sau dată în viitor).' }, 400);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'anuleaza-plata': {
      if (!isUuid(body.paymentId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('cancel_subscription_payment', { p_payment: body.paymentId });
      if (error?.code === '23514') return jsonResponse({ error: 'Doar ultima plată poate fi anulată.' }, 409);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'incheie': {
      if (!isUuid(body.subscriptionId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const month = parseMonth(body.endMonth);
      if (!month.ok) return jsonResponse({ error: month.error }, 400);
      const { error } = await supabase.rpc('end_subscription', { p_subscription: body.subscriptionId, p_ends_on: month.value });
      if (error?.code === '22023') {
        return jsonResponse({ error: 'Luna de încheiere trebuie să fie după luna de început și cel târziu luna viitoare.' }, 400);
      }
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'reaminteste': {
      if (!isUuid(body.serviceId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      if (!locals.personalData || !(await locals.email.isConfigured())) {
        return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată sau este dezactivată în consola developer.' }, 503);
      }
      const { data, error } = await supabase.rpc('subscription_reminder_targets', { p_service: body.serviceId });
      if (error) return rpcErrorResponse(error);
      const targets = (data ?? []) as { subscription_id: string; email: string }[];
      const message = subscriptionReminderEmail(subscriptionsLink(url.origin));
      const sent: string[] = [];
      for (const target of targets) {
        if (await notify(locals, target.email, message, 'abonament-restanta')) sent.push(target.subscription_id);
      }
      if (sent.length > 0) {
        const { error: markError } = await supabase.rpc('mark_subscriptions_reminded', { p_subscriptions: sent });
        if (markError) console.error('Reamintirile trimise nu au putut fi marcate', { code: markError.code });
      }
      return jsonResponse({ ok: true, sent: sent.length, failed: targets.length - sent.length });
    }

    default:
      return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }
};
