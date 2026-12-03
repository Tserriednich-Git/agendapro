import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, addBlock, availability, cancel, catalog, confirmPayment, findBooking, makeBooking, provision, publicBooking, publicSlugs, reap, saveCoupon, updateBrand, updateHours } from './model.mjs';
import { notificationSender, runReminders, stripeProvider } from './providers.mjs';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const assert = (value, status, message) => { if (!value) throw new AppError(status, message); };
const hash = value => createHash('sha256').update(value).digest();
const equals = (value, expected) => typeof value === 'string' && typeof expected === 'string' && timingSafeEqual(hash(value), hash(expected));
const bearer = req => typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
const demoTokens = { 'barberia-norte': 'demo-barberia', 'clinica-brisa': 'demo-clinica', 'salon-ambar': 'demo-salon' };
const serverHeaders = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= 32768, 413, 'Solicitud demasiado grande.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req) {
  const bytes = await readBody(req);
  let json;
  try { json = JSON.parse(bytes); } catch { throw new AppError(400, 'JSON inválido.'); }
  assert(json && typeof json === 'object' && !Array.isArray(json), 400, 'Se esperaba un objeto JSON.');
  return json;
}
function send(res, status, value) {
  res.writeHead(status, { ...serverHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function staticResponse(res, path, root) {
  const file = path.startsWith('/assets/') ? resolve(root, '.' + path) : resolve(root, 'index.html');
  assert(file.startsWith(root + sep), 404, 'No encontrado.');
  let data;
  try { data = await readFile(file); } catch { throw new AppError(404, 'La interfaz requiere npm run build o npm run dev.'); }
  res.writeHead(200, { ...serverHeaders, 'content-type': mime[extname(file)] ?? 'application/octet-stream',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    'cache-control': 'no-cache' });
  res.end(data);
}

export function createAgendaServer({ store, env = process.env, now = Date.now, network = fetch, uiRoot = dist } = {}) {
  const stripe = stripeProvider(env, network);
  let adminTokens = {};
  if (env.ADMIN_TOKENS) {
    adminTokens = JSON.parse(env.ADMIN_TOKENS);
    if (!adminTokens || typeof adminTokens !== 'object' || Object.values(adminTokens).some(token => typeof token !== 'string' || token.length < 24) ||
      new Set(Object.values(adminTokens)).size !== Object.values(adminTokens).length) throw new Error('Cada negocio necesita un ADMIN_TOKENS distinto y de 24 caracteres o más.');
  }
  const isDemo = env.DEMO_MODE === '1';
  if (env.PROVISIONING_TOKEN && env.PROVISIONING_TOKEN.length < 24) throw new Error('PROVISIONING_TOKEN debe tener al menos 24 caracteres.');
  if (!isDemo && (!stripe || (!Object.keys(adminTokens).length && !env.PROVISIONING_TOKEN))) throw new Error('Configura Stripe y un token para la administración.');
  const deliver = notificationSender(env, network);
  async function admin(req, slug) {
    const token = bearer(req);
    assert(token, 401, 'Credenciales inválidas para este negocio.');
    if (equals(token, adminTokens[slug] || (isDemo ? demoTokens[slug] : undefined))) return;
    const state = await store.get(slug);
    assert(equals(hash(token).toString('hex'), state.adminHash), 401, 'Credenciales inválidas para este negocio.');
  }
  const bookingAccess = (req, booking) => assert(equals(req.headers['x-reservation-token'], booking.access), 404, 'Reserva no encontrada.');
  const server = createServer(async (req, res) => {
    try {
      const method = req.method, url = new URL(req.url, 'http://localhost');
      const path = decodeURIComponent(url.pathname), segments = path.split('/').filter(Boolean);
      if (method === 'GET' && path === '/api/health') return send(res, 200, { status: 'ok', payments: stripe?.mode ?? 'simulated', demo: isDemo, onboarding: Boolean(env.PROVISIONING_TOKEN) });
      if (method === 'POST' && path === '/api/businesses') {
        assert(equals(bearer(req), env.PROVISIONING_TOKEN), 403, 'Alta de negocios no autorizada.');
        const key = randomBytes(32).toString('base64url');
        const state = provision(await jsonBody(req), hash(key).toString('hex'));
        await store.create(state);
        return send(res, 201, { business: catalog(state), adminToken: key });
      }
      if (method === 'GET' && path === '/api/businesses') {
        const rows = await Promise.all((await store.slugs()).map(slug => store.get(slug)));
        return send(res, 200, rows.map(catalog));
      }
      if (method === 'POST' && path === '/api/webhooks/stripe') {
        assert(stripe, 404, 'Stripe no configurado.');
        const event = stripe.event(await readBody(req), req.headers['stripe-signature'], now());
        const entity = event.data?.object;
        const slug = entity?.metadata?.tenant;
        if ((stripe.mode === 'stripe-live' && event.livemode !== true) || (stripe.mode === 'stripe-test' && event.livemode === true) ||
          !['checkout.session.completed', 'checkout.session.expired', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type) ||
          typeof event.id !== 'string' || !publicSlugs.test(slug || '')) return send(res, 200, { ignored: true });
        await store.edit(slug, state => {
          if (state.events.includes(event.id)) return;
          if (event.type.startsWith('customer.subscription.')) {
            if (entity.id === state.subscription.externalId && (state.subscription.updatedAt ?? 0) <= (event.created ?? 0)) {
              state.subscription.status = entity.status;
              state.subscription.updatedAt = event.created ?? 0;
            }
          } else if (entity.metadata.kind === 'plan' && entity.mode === 'subscription') {
            if (event.type === 'checkout.session.completed' && entity.payment_status === 'paid' && typeof entity.subscription === 'string' &&
              (!state.subscription.externalId || state.subscription.externalId === entity.subscription ||
                ['canceled', 'incomplete_expired'].includes(state.subscription.status)) &&
              (state.subscription.updatedAt ?? 0) <= (event.created ?? 0)) {
              state.subscription = { status: 'active', externalId: entity.subscription,
                customer: typeof entity.customer === 'string' ? entity.customer : null, updatedAt: event.created ?? 0 };
            }
          } else if (entity.metadata.booking && entity.mode === 'payment') {
            const booking = findBooking(state, entity.metadata.booking);
            assert(booking.payment !== 'demo-pending' && (!booking.session || booking.session === entity.id), 400, 'La sesión no pertenece a la reserva.');
            if (event.type === 'checkout.session.expired' && booking.status === 'held') cancel(state, booking, now());
            if (event.type === 'checkout.session.completed' && entity.payment_status === 'paid') {
              assert(entity.amount_total === booking.deposit && entity.currency === state.currency, 400, 'Importe o moneda no coincide.');
              if (booking.status === 'held' && Date.parse(booking.holdUntil) > now()) confirmPayment(state, booking, now());
              else if (booking.status !== 'confirmed') booking.payment = 'manual-review';
            }
          }
          state.events.push(event.id);
        });
        return send(res, 200, { received: true });
      }
      if (segments[0] !== 'api' && method === 'GET') return await staticResponse(res, path, uiRoot);
      assert(segments[0] === 'api' && segments[1] === 'businesses' && publicSlugs.test(segments[2] || ''), 404, 'Ruta no encontrada.');
      const [, , slug, section, item, action] = segments;
      if (method === 'GET' && !section) return send(res, 200, catalog(await store.get(slug)));
      if (method === 'GET' && section === 'availability') return send(res, 200, availability(await store.get(slug), Object.fromEntries(url.searchParams), now()));
      if (method === 'POST' && section === 'reservations' && !item) {
        stripe?.assertDepositTenant(slug);
        const payload = await jsonBody(req);
        const { booking, currency } = await store.edit(slug, state => {
          reap(state, now());
          return { booking: makeBooking(state, payload, { now: now(), stripe: Boolean(stripe) }), currency: state.currency };
        });
        if (!stripe) return send(res, 201, { reservation: publicBooking(booking, true), checkout: 'simulated' });
        // Keep the reservation held even if Checkout times out. The remote session
        // may still have been created and a signed webhook can confirm it.
        const session = await stripe.deposit(slug, booking, currency);
        await store.edit(slug, state => { findBooking(state, booking.id).session = session.id; });
        return send(res, 201, { reservation: publicBooking(booking, true), checkout: stripe.mode, url: session.url });
      }
      if (section === 'reservations' && item && method === 'GET' && !action) {
        const state = await store.get(slug), booking = findBooking(state, item);
        bookingAccess(req, booking);
        const customer = state.customers[booking.email];
        return send(res, 200, { ...publicBooking(booking), ...(booking.status === 'confirmed' && booking.canSeeCard ? { loyalty: { points: customer.points, card: customer.card } } : {}) });
      }
      if (section === 'reservations' && item && action === 'pay-demo' && method === 'POST') {
        assert(isDemo && !stripe, 404, 'Pago simulado no disponible.');
        const booking = await store.edit(slug, state => {
          const record = findBooking(state, item);
          bookingAccess(req, record);
          return confirmPayment(state, record, now());
        });
        return send(res, 200, publicBooking(booking));
      }
      if (section === 'admin') {
        await admin(req, slug);
        if (method === 'GET' && !item) {
          const state = await store.get(slug);
          return send(res, 200, { catalog: catalog(state), bookings: state.bookings.map(({ access, canSeeCard, ...details }) => details),
            blocks: state.blocks, subscription: { status: state.subscription.status, portal: Boolean(stripe && state.subscription.customer) }, coupons: state.coupons,
            hours: state.professionals.map(({ id, hours }) => ({ id, hours })),
            loyalty: Object.entries(state.customers).map(([email, customer]) => ({ email, name: customer.name, points: customer.points })),
            notifications: state.notifications.map(({ recipient, lease, ...details }) => details) });
        }
        if (method === 'POST' && item === 'blocks') {
          const payload = await jsonBody(req);
          return send(res, 201, await store.edit(slug, state => addBlock(state, payload, now())));
        }
        if (method === 'PATCH' && item === 'branding') {
          const payload = await jsonBody(req);
          return send(res, 200, await store.edit(slug, state => updateBrand(state, payload)));
        }
        if (method === 'PATCH' && item === 'hours') {
          const payload = await jsonBody(req);
          return send(res, 200, await store.edit(slug, state => updateHours(state, payload)));
        }
        if (method === 'POST' && item === 'coupons') {
          const payload = await jsonBody(req);
          return send(res, 201, await store.edit(slug, state => saveCoupon(state, payload)));
        }
        if (method === 'POST' && item === 'subscription') {
          if (!stripe) return send(res, 200, await store.edit(slug, state => {
            state.subscription = { status: 'demo-active', externalId: null };
            return state.subscription;
          }));
          const attempt = await store.edit(slug, state => {
            assert(!['active', 'past_due', 'unpaid'].includes(state.subscription.status), 409, 'La suscripción ya existe.');
            if (state.subscription.checkout?.expiry > now()) return state.subscription.checkout;
            state.subscription.checkout = { id: randomUUID(), expiry: now() + 35 * 60_000 };
            return state.subscription.checkout;
          });
          const session = await stripe.subscription(slug, attempt);
          return send(res, 200, { status: stripe.mode, url: session.url });
        }
        if (method === 'POST' && item === 'billing-portal') {
          const state = await store.get(slug);
          assert(stripe && state.subscription.customer, 404, 'Portal de facturas no disponible.');
          return send(res, 200, { url: (await stripe.portal(slug, state.subscription.customer)).url });
        }
        if (isDemo && method === 'POST' && item === 'reminders') {
          const processed = await runReminders({ slugs: async () => [slug], edit: store.edit }, async () => 'simulated', now());
          return send(res, 200, { processed });
        }
      }
      throw new AppError(404, 'Ruta no encontrada.');
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      const status = error.status ?? (error instanceof URIError ? 400 : 500);
      if (status >= 500 && !(error instanceof AppError)) console.error('AgendaPro:', error.name);
      send(res, status, { error: error instanceof AppError ? error.message : 'No se pudo completar la operación.' });
    }
  });
  const clock = () => runReminders(store, deliver, now());
  return { server, clock };
}
