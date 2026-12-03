import { randomUUID } from 'node:crypto';

export const businessSeeds = [
  { slug: 'barberia-norte', name: 'Barbería Norte', tagline: 'Cortes precisos, sin esperar.', color: '#f3a36b', icon: '✂', prefix: 'bn',
    services: [['Corte clásico', 30, 1800], ['Corte y barba', 45, 2800], ['Barba', 30, 1000]], people: ['Nico Reyes', 'Diego Cruz'] },
  { slug: 'clinica-brisa', name: 'Clínica Brisa', tagline: 'Haz tiempo para sentirte mejor.', color: '#8cc9ae', icon: '+', prefix: 'cb',
    services: [['Consulta inicial', 45, 4200], ['Control', 30, 3000], ['Sesión de bienestar', 60, 5500]], people: ['Dra. Ana Torres', 'Dr. Luis Peña'] },
  { slug: 'salon-ambar', name: 'Salón Ámbar', tagline: 'Cuidado personal, a tu ritmo.', color: '#cdb7ef', icon: '✦', prefix: 'sa',
    services: [['Manicure', 30, 2200], ['Peinado', 45, 3500], ['Tratamiento', 60, 4800]], people: ['Sara Soto', 'Mía Castillo'] }
];

export function seed(row) {
  const openHours = [{ days: [1, 2, 3, 4, 5, 6], start: '09:00', end: '17:00' }];
  return {
    slug: row.slug, name: row.name, tagline: row.tagline, color: row.color, icon: row.icon,
    timezone: 'America/Panama', currency: 'usd', offsetMinutes: -300,
    services: row.services.map(([name, minutes, cents], index) => ({ id: row.prefix + '-s' + index, name, minutes, cents, deposit: Math.ceil(cents * .25) })),
    professionals: row.people.map((name, index) => ({ id: row.prefix + '-p' + index, name, hours: openHours })),
    bookings: [], blocks: [], customers: {}, coupons: [{ code: 'HOLA10', percent: 10, pointsCost: 0 }, { code: 'PUNTOS15', percent: 15, pointsCost: 100 }],
    notifications: [], subscription: { status: 'trialing', externalId: null }, events: []
  };
}

export function provision(input, adminHash) {
  const { slug, name, tagline, service, professional } = input;
  requireValue(typeof slug === 'string' && publicSlugs.test(slug), 400, 'Identificador inválido.');
  requireValue([name, tagline, service, professional].every(value => typeof value === 'string' &&
    value.trim().length >= 2 && value.trim().length <= 85), 400, 'Completa los datos del negocio.');
  const minutes = Number(input.minutes), cents = Number(input.cents);
  requireValue(Number.isInteger(minutes) && minutes >= 15 && minutes <= 240 && minutes % 15 === 0, 400, 'Duración inválida.');
  requireValue(Number.isInteger(cents) && cents >= 500 && cents <= 100_000, 400, 'El precio debe estar entre 5 y 1000 USD.');
  return { ...seed({ slug, name: name.trim(), tagline: tagline.trim(), icon: '✦', prefix: slug,
    color: /^#[0-9a-f]{6}$/i.test(input.color ?? '') ? input.color : '#8cc9ae',
    services: [[service.trim(), minutes, cents]], people: [professional.trim()] }), adminHash };
}

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const requireValue = (ok, status, message) => { if (!ok) throw new AppError(status, message); };
const iso = time => new Date(time).toISOString();
const minute = 60_000;
const day = 86_400_000;
export const validDay = /^\d{4}-\d{2}-\d{2}$/;
export const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const validPhone = /^\+[1-9]\d{7,14}$/;
const validClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const publicSlugs = /^[a-z0-9-]{2,40}$/;
export const readDate = value => {
  requireValue(typeof value === 'string' && validDay.test(value), 400, 'Fecha inválida.');
  const time = Date.parse(value + 'T00:00:00Z');
  requireValue(Number.isFinite(time) && iso(time).slice(0, 10) === value, 400, 'Fecha inválida.');
  return time;
};
function inDay(date, clock, offset) {
  requireValue(typeof clock === 'string' && validClock.test(clock), 400, 'Hora inválida.');
  const [hours, minutes] = clock.split(':').map(Number);
  return readDate(date) + (hours * 60 + minutes - offset) * minute;
}
const inFuture = (record, now) => record.status !== 'cancelled' &&
  (record.status !== 'held' || Date.parse(record.holdUntil) > now);
const overlapping = (from, to, a, b) => from < Date.parse(b) && to > Date.parse(a);
const serviceFor = (state, id) => state.services.find(service => service.id === id);
const personFor = (state, id) => state.professionals.find(person => person.id === id);

export function catalog(state) {
  const { slug, name, tagline, color, icon, timezone, currency, services, professionals } = state;
  return { slug, name, tagline, color, icon, timezone, currency, services, professionals: professionals.map(({ id, name }) => ({ id, name })) };
}

export function availability(state, { date, serviceId, professionalId }, now = Date.now()) {
  const local = readDate(date);
  const service = serviceFor(state, serviceId), person = personFor(state, professionalId);
  requireValue(service && person, 404, 'Servicio o profesional no disponible.');
  const weekday = new Date(local).getUTCDay();
  const busy = [...state.blocks, ...state.bookings.filter(item => inFuture(item, now))]
    .filter(item => item.professionalId === professionalId);
  const options = new Set();
  for (const schedule of person.hours.filter(item => item.days.includes(weekday))) {
    const start = inDay(date, schedule.start, state.offsetMinutes), end = inDay(date, schedule.end, state.offsetMinutes);
    for (let at = start; at + service.minutes * minute <= end; at += 15 * minute) {
      const until = at + service.minutes * minute;
      if (at >= now && at < now + 90 * day && !busy.some(item => overlapping(at, until, item.start, item.end))) options.add(iso(at));
    }
  }
  return [...options].sort();
}

export function makeBooking(state, input, { now = Date.now(), stripe = false } = {}) {
  const { date, serviceId, professionalId, slot, client, email, phone = '', coupon = '', loyaltyToken, emailOptIn, whatsappOptIn } = input;
  const mail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  requireValue(typeof client === 'string' && client.trim().length >= 2 && client.trim().length <= 70, 400, 'Ingresa tu nombre.');
  requireValue(mail.length <= 160 && validEmail.test(mail), 400, 'Ingresa un correo válido.');
  requireValue(!whatsappOptIn || (typeof phone === 'string' && validPhone.test(phone)), 400, 'Usa un número internacional para WhatsApp.');
  requireValue(typeof coupon === 'string' && coupon.length < 30, 400, 'Cupón inválido.');
  requireValue(availability(state, { date, serviceId, professionalId }, now).includes(slot), 409, 'El horario ya no está disponible.');
  const service = serviceFor(state, serviceId);
  const owner = state.customers[mail] ?? { name: client.trim(), points: 0, card: randomUUID() };
  const code = coupon.trim().toUpperCase();
  const discount = code ? state.coupons.find(item => item.code === code) : null;
  requireValue(!code || discount, 400, 'Cupón desconocido.');
  requireValue(!discount?.pointsCost || (owner.card === loyaltyToken && owner.points >= discount.pointsCost), 400, 'Ingresa tu tarjeta y verifica los puntos disponibles.');
  const total = Math.max(0, Math.round(service.cents * (100 - (discount?.percent ?? 0)) / 100));
  const booking = { id: randomUUID(), access: randomUUID(), client: client.trim(), email: mail,
    phone: whatsappOptIn ? phone : '', emailOptIn: emailOptIn === true, whatsappOptIn: whatsappOptIn === true,
    serviceId, professionalId, date, start: slot, end: iso(Date.parse(slot) + service.minutes * minute), total,
    deposit: Math.min(total, service.deposit), points: Math.floor(total / 100), pointsCost: discount?.pointsCost ?? 0,
    coupon: code, canSeeCard: !state.customers[mail] || owner.card === loyaltyToken, status: 'held', payment: stripe ? 'stripe-pending' : 'demo-pending',
    holdUntil: iso(now + 35 * minute), createdAt: iso(now) };
  state.customers[mail] = owner;
  owner.points -= booking.pointsCost;
  state.bookings.push(booking);
  return booking;
}

export function findBooking(state, id) {
  const booking = state.bookings.find(record => record.id === id);
  requireValue(booking, 404, 'Reserva no encontrada.');
  return booking;
}
export function publicBooking(booking, includeToken = false) {
  const { id, date, start, total, deposit, status, holdUntil } = booking;
  return { id, date, start, total, deposit, status, holdUntil, ...(includeToken ? { token: booking.access } : {}) };
}

export function confirmPayment(state, booking, now = Date.now()) {
  if (booking.status === 'confirmed') return booking;
  requireValue(booking.status === 'held' && Date.parse(booking.holdUntil) > now, 409, 'La retención caducó.');
  booking.status = 'confirmed';
  booking.payment = 'paid';
  state.customers[booking.email].points += booking.points;
  for (const channel of ['email', 'whatsapp']) {
    if (!booking[channel + 'OptIn']) continue;
    const recipient = channel === 'email' ? booking.email : booking.phone;
    state.notifications.push({ id: randomUUID(), bookingId: booking.id, channel, recipient, dueAt: iso(Math.max(now, Date.parse(booking.start) - 24 * 60 * minute)),
      status: 'pending', attempts: 0 });
  }
  return booking;
}

export function cancel(state, booking, now = Date.now()) {
  requireValue(booking.status === 'held', 409, 'Los depósitos cobrados requieren conciliación y reembolso manual.');
  booking.status = 'cancelled';
  booking.cancelledAt = iso(now);
  state.customers[booking.email].points += booking.pointsCost;
}
export function reap(state, now = Date.now()) {
  state.bookings.filter(booking => booking.status === 'held' && Date.parse(booking.holdUntil) <= now).forEach(booking => cancel(state, booking, now));
}

export function addBlock(state, input, now = Date.now()) {
  const { date, professionalId, from, to, note } = input;
  requireValue(personFor(state, professionalId), 404, 'Profesional no encontrado.');
  const start = inDay(date, from, state.offsetMinutes), end = inDay(date, to, state.offsetMinutes);
  requireValue(end > start && end > now, 400, 'El bloqueo debe terminar después y estar vigente.');
  requireValue(!state.bookings.some(booking => booking.professionalId === professionalId && inFuture(booking, now) &&
    overlapping(start, end, booking.start, booking.end)), 409, 'Hay una reserva activa en esas horas.');
  const block = { id: randomUUID(), professionalId, start: iso(start), end: iso(end), note: typeof note === 'string' ? note.slice(0, 100) : '' };
  state.blocks.push(block);
  return block;
}

export function updateBrand(state, input) {
  for (const field of ['name', 'tagline']) {
    requireValue(typeof input[field] === 'string' && input[field].trim().length >= 2 && input[field].trim().length <= 85, 400, 'Nombre o descripción inválidos.');
  }
  requireValue(typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color), 400, 'Color inválido.');
  Object.assign(state, { name: input.name.trim(), tagline: input.tagline.trim(), color: input.color });
  return catalog(state);
}

export function updateHours(state, input) {
  const person = personFor(state, input.professionalId);
  requireValue(person, 404, 'Profesional no encontrado.');
  const { start, end } = input;
  const days = typeof input.days === 'string' ? [...new Set(input.days.split(',').map(value => value.trim()))] : [];
  requireValue(days.length && days.every(value => /^[0-6]$/.test(value)), 400, 'Indica días de 0 a 6 separados por comas.');
  requireValue(validClock.test(start ?? '') && validClock.test(end ?? '') && start < end, 400, 'Horario inválido.');
  person.hours = [{ days: days.map(Number), start, end }];
  return { professionalId: person.id, hours: person.hours };
}

export function saveCoupon(state, input) {
  const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
  const percent = Number(input.percent), pointsCost = Number(input.pointsCost);
  requireValue(/^[A-Z0-9-]{3,24}$/.test(code), 400, 'El cupón requiere de 3 a 24 letras, números o guiones.');
  requireValue(Number.isInteger(percent) && percent >= 1 && percent <= 80, 400, 'El descuento debe ser de 1 a 80 por ciento.');
  requireValue(Number.isInteger(pointsCost) && pointsCost >= 0 && pointsCost <= 10000, 400, 'Costo de puntos inválido.');
  const value = { code, percent, pointsCost };
  const existing = state.coupons.findIndex(item => item.code === code);
  if (existing >= 0) state.coupons[existing] = value;
  else {
    requireValue(state.coupons.length < 100, 400, 'Límite de cupones alcanzado.');
    state.coupons.push(value);
  }
  return value;
}
