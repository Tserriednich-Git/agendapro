import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, reap } from './model.mjs';

export function stripeProvider(env, network = fetch) {
  if (!env.STRIPE_SECRET_KEY) return null;
  const settings = {
    key: env.STRIPE_SECRET_KEY, secret: env.STRIPE_WEBHOOK_SECRET, origin: env.APP_ORIGIN, price: env.STRIPE_PRICE_ID
  };
  const live = env.STRIPE_LIVE === '1';
  if (!settings.key.startsWith(live ? 'sk_live_' : 'sk_test_') || !settings.secret || !settings.origin) throw new Error('Stripe requiere clave del entorno activo, secreto de firma y APP_ORIGIN.');
  if (live && env.DEMO_MODE === '1') throw new Error('El modo demo no puede cobrar con Stripe Live.');
  const origin = new URL(settings.origin);
  if (origin.protocol !== 'https:' && !(!live && origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname))) throw new Error('APP_ORIGIN debe ser HTTPS o localhost en pruebas.');
  const accounts = env.STRIPE_CONNECT_ACCOUNTS ? JSON.parse(env.STRIPE_CONNECT_ACCOUNTS) : {};
  if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts) || Object.values(accounts).some(id => !/^acct_[a-z0-9]+$/i.test(id))) throw new Error('STRIPE_CONNECT_ACCOUNTS tiene identificadores inválidos.');
  async function post(route, fields, idempotencyKey) {
    const response = await network('https://api.stripe.com/v1/' + route, {
      method: 'POST', headers: { authorization: 'Bearer ' + settings.key, ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
      body: new URLSearchParams(fields), signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw new AppError(502, 'Stripe no pudo iniciar la operación.');
    return response.json();
  }
  const checkout = (fields, key) => post('checkout/sessions', fields, key);
  const assertDepositTenant = slug => {
    if (live && !Object.hasOwn(accounts, slug)) throw new AppError(503, 'Completa la conexión de pagos de este negocio antes de recibir reservas.');
  };
  return {
    mode: live ? 'stripe-live' : 'stripe-test',
    assertDepositTenant,
    deposit: (slug, booking, currency) => checkout({
      mode: 'payment', 'line_items[0][price_data][currency]': currency,
      'line_items[0][price_data][product_data][name]': 'Depósito de la reserva',
      'line_items[0][price_data][unit_amount]': booking.deposit, 'line_items[0][quantity]': '1',
      'payment_method_types[0]': 'card', expires_at: Math.floor(Date.parse(booking.holdUntil) / 1000),
      'metadata[tenant]': slug, 'metadata[booking]': booking.id,
      ...(Object.hasOwn(accounts, slug) ? { 'payment_intent_data[transfer_data][destination]': accounts[slug] } : {}),
      success_url: origin.origin + '/?negocio=' + slug + '&pago=retorno',
      cancel_url: origin.origin + '/?negocio=' + slug + '&pago=cancelado'
    }, 'reservation-' + booking.id),
    subscription: (slug, attempt) => {
      if (!settings.price) throw new AppError(503, 'Configura STRIPE_PRICE_ID para iniciar la suscripción.');
      return checkout({
        mode: 'subscription', 'line_items[0][price]': settings.price, 'line_items[0][quantity]': '1',
        'metadata[tenant]': slug, 'metadata[kind]': 'plan', expires_at: Math.floor(attempt.expiry / 1000),
        'subscription_data[metadata][tenant]': slug,
        success_url: origin.origin + '/?negocio=' + slug + '&plan=retorno',
        cancel_url: origin.origin + '/?negocio=' + slug + '&plan=cancelado'
      }, 'subscription-' + slug + '-' + attempt.id);
    },
    portal: (slug, customer) => post('billing_portal/sessions', { customer, return_url: origin.origin + '/?negocio=' + slug + '&plan=retorno' }),
    event: (raw, header, clock) => stripeEvent(raw, header, settings.secret, clock)
  };
}

export function stripeEvent(raw, header, secret, now = Date.now()) {
  const pieces = String(header || '').split(',').map(part => part.split('='));
  const timestamp = Number(pieces.find(([label]) => label === 't')?.[1]);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now / 1000 - timestamp) > 300) throw new AppError(400, 'Firma vencida o inválida.');
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  const verified = pieces.some(([label, value]) => label === 'v1' && /^[0-9a-f]{64}$/i.test(value || '') &&
    timingSafeEqual(expected, Buffer.from(value, 'hex')));
  if (!verified) throw new AppError(400, 'Firma inválida.');
  try { return JSON.parse(raw); } catch { throw new AppError(400, 'Evento inválido.'); }
}

export function notificationSender(env, network = fetch) {
  const graph = env.WHATSAPP_GRAPH_VERSION, number = env.WHATSAPP_PHONE_NUMBER_ID;
  if (env.WHATSAPP_ACCESS_TOKEN && (!/^v\d+\.\d+$/.test(graph ?? '') || !/^\d+$/.test(number ?? '') || !env.WHATSAPP_TEMPLATE)) throw new Error('Configura versión, número y plantilla de WhatsApp.');
  if (env.RESEND_API_KEY && !env.RESEND_FROM) throw new Error('Configura RESEND_FROM.');
  return async job => {
    const url = job.channel === 'email' ? env.EMAIL_WEBHOOK_URL : env.WHATSAPP_WEBHOOK_URL;
    if (env.DEMO_MODE === '1') return 'simulated';
    let endpoint, token, body;
    const appointment = new Intl.DateTimeFormat('es-PA', {dateStyle:'medium',timeStyle:'short',timeZone:'America/Panama'}).format(new Date(job.startsAt));
    if (url) {
      endpoint = new URL(url);
      token = env.NOTIFICATION_WEBHOOK_TOKEN;
      body = { id: job.id, channel: job.channel, destination: job.recipient, startsAt: job.startsAt, business: job.business, template: 'appointment-reminder' };
    } else if (job.channel === 'email' && env.RESEND_API_KEY) {
      endpoint = new URL('https://api.resend.com/emails');
      token = env.RESEND_API_KEY;
      body = { from:env.RESEND_FROM, to:[job.recipient], subject:'Recordatorio de tu reserva',
        text:'Te esperamos en ' + job.business + ' el ' + appointment + ' (hora de Panamá).' };
    } else if (job.channel === 'whatsapp' && env.WHATSAPP_ACCESS_TOKEN) {
      endpoint = new URL('https://graph.facebook.com/' + graph + '/' + number + '/messages');
      token = env.WHATSAPP_ACCESS_TOKEN;
      body = { messaging_product:'whatsapp', to:job.recipient.slice(1), type:'template',
        template:{ name:env.WHATSAPP_TEMPLATE, language:{code:env.WHATSAPP_LANGUAGE||'es'},
          components:[{type:'body',parameters:[job.business,appointment].map(text=>({type:'text',text}))}] } };
    } else return 'simulated';
    if (endpoint.protocol !== 'https:') throw new Error('El destino del proveedor debe usar HTTPS.');
    const response = await network(endpoint, { method:'POST', signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json','idempotency-key':job.id,...(token?{authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body) });
    if (!response.ok) throw new Error('Proveedor no disponible.');
    return 'accepted';
  };
}

export async function runReminders(store, deliver, now = Date.now()) {
  let processed = 0;
  for (const slug of await store.slugs()) {
    const jobs = await store.edit(slug, state => {
      reap(state, now);
      const ready = state.notifications.filter(job =>
        (job.status === 'pending' && Date.parse(job.dueAt) <= now) ||
        (job.status === 'sending' && Date.parse(job.lease) <= now)).slice(0, 10);
      return ready.flatMap(job => {
        const booking = state.bookings.find(item => item.id === job.bookingId);
        if (!booking || booking.status !== 'confirmed' || Date.parse(booking.start) <= now) {
          job.status = 'skipped'; return [];
        }
        if (job.attempts >= 3) { job.status = 'failed'; return []; }
        job.status = 'sending';
        job.attempts++;
        job.lease = new Date(now + 120_000).toISOString();
        return [{ ...job, startsAt: booking.start, business: state.name }];
      });
    });
    for (const job of jobs) {
      let outcome;
      try { outcome = await deliver(job); } catch { outcome = 'failed'; }
      await store.edit(slug, state => {
        const claimed = state.notifications.find(item => item.id === job.id);
        if (claimed?.status !== 'sending' || claimed.lease !== job.lease) return;
        claimed.status = outcome === 'failed' && claimed.attempts < 3 ? 'pending' : outcome;
        if (claimed.status === 'pending') claimed.dueAt = new Date(now + 300_000 * claimed.attempts).toISOString();
        else claimed.finishedAt = new Date(now).toISOString();
      });
      processed++;
    }
  }
  return processed;
}
