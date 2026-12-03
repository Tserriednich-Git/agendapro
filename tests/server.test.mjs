import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgendaServer } from '../src/server.mjs';
import { memoryStore } from '../src/store.mjs';
import { notificationSender, runReminders, stripeEvent, stripeProvider } from '../src/providers.mjs';

const now = Date.parse('2027-01-04T13:00:00Z');
const slug = 'barberia-norte';
const reserve = '/businesses/' + slug + '/reservations';
const headers = { authorization: 'Bearer demo-barberia' };
const input = { serviceId:'bn-s0', professionalId:'bn-p0', date:'2027-01-04', slot:'2027-01-04T14:00:00.000Z',
  client:'Cliente de prueba', email:'example@example.test', emailOptIn:true, whatsappOptIn:true, phone:'+50760001234' };

async function harness(t, options = {}) {
  const app = createAgendaServer({store:memoryStore(),env:{DEMO_MODE:'1'},now:()=>now,...options});
  await once(app.server.listen(0,'127.0.0.1'),'listening');
  t.after(() => new Promise(resolve=>app.server.close(resolve)));
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api';
  return async (route, {body, method=body?'POST':'GET', extra={}, raw}={}) => {
    const response = await fetch(base+route,{method,headers:{...extra,...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:raw?{body:raw}:{})});
    return [response.status,await response.json()];
  };
}

test('tres negocios aislados, retención atómica, cobro y recordatorios', async t => {
  const api=await harness(t);
  const [success, catalogs]=await api('/businesses');
  assert.equal(success,200);
  assert.deepEqual(catalogs.map(item=>item.slug),[slug,'clinica-brisa','salon-ambar']);
  assert.equal('customers' in catalogs[0],false);
  assert.deepEqual((await api('/businesses/clinica-brisa/admin',{extra:headers}))[0],401);
  const query = '?date=2027-01-04&serviceId=bn-s0&professionalId=bn-p0';
  const [,slots]=await api('/businesses/'+slug+'/availability'+query);
  assert.ok(slots.includes(input.slot));
  const requests=await Promise.all([api(reserve,{body:input}),api(reserve,{body:input}),api(reserve,{body:input})]);
  assert.deepEqual(requests.map(([status])=>status).sort(),[201,409,409]);
  const [,winner]=requests.find(([status])=>status===201);
  const booking=winner.reservation;
  assert.equal((await api(reserve+'/'+booking.id))[0],404);
  const extra={'x-reservation-token':booking.token};
  assert.equal((await api('/businesses/clinica-brisa/reservations/'+booking.id,{extra}))[0],404);
  assert.equal((await api(reserve+'/'+booking.id+'/pay-demo',{method:'POST',extra}))[1].status,'confirmed');
  await api(reserve+'/'+booking.id+'/pay-demo',{method:'POST',extra});
  const [,receipt]=await api(reserve+'/'+booking.id,{extra});
  assert.equal(receipt.loyalty.points,18);
  assert.ok(receipt.loyalty.card);
  assert.equal((await api('/businesses/'+slug+'/admin/reminders',{method:'POST',extra:headers}))[1].processed,2);
  assert.equal((await api('/businesses/'+slug+'/admin/reminders',{method:'POST',extra:headers}))[1].processed,0);
  const [,overview]=await api('/businesses/'+slug+'/admin',{extra:headers});
  assert.equal(overview.bookings.length,1);
  assert.equal(overview.bookings[0].access,undefined);
  assert.ok(overview.notifications.every(item=>item.status==='simulated'&&!item.recipient));
});

test('bloqueos, identidad de tarjeta, marca y suscripción de prueba', async t => {
  const api=await harness(t);
  const business='/businesses/'+slug;
  const block={date:input.date,professionalId:input.professionalId,from:'09:00',to:'10:00',note:'Descanso'};
  assert.equal((await api(business+'/admin/blocks',{body:block,extra:headers}))[0],201);
  assert.equal((await api(reserve,{body:input}))[0],409);
  const adjusted={...input,slot:'2027-01-04T15:00:00.000Z',coupon:'PUNTOS15'};
  assert.equal((await api(reserve,{body:adjusted}))[0],400);
  const [ok, {reservation}]=await api(reserve,{body:{...adjusted,coupon:'HOLA10'}});
  assert.equal(ok,201);
  assert.equal(reservation.total,1620);
  const [,updated]=await api(business+'/admin/branding',{method:'PATCH',body:{name:'Norte Azul',tagline:'Reserva tus citas',color:'#6da2ca'},extra:headers});
  assert.equal(updated.name,'Norte Azul');
  assert.equal((await api(business))[1].name,'Norte Azul');
  const [couponSaved]=await api(business+'/admin/coupons',{body:{code:'AMIGOS',percent:'20',pointsCost:'0'},extra:headers});
  assert.equal(couponSaved,201);
  const [scheduleSaved]=await api(business+'/admin/hours',{method:'PATCH',body:{professionalId:'bn-p1',start:'10:00',end:'12:00',days:'1,2'},extra:headers});
  assert.equal(scheduleSaved,200);
  const [,newSlots]=await api(business+'/availability?date=2027-01-04&serviceId=bn-s0&professionalId=bn-p1');
  assert.equal(newSlots[0],'2027-01-04T15:00:00.000Z');
  assert.equal((await api(business+'/admin/subscription',{method:'POST',extra:headers}))[1].status,'demo-active');
});

test('Stripe de prueba requiere firma válida y concilia una sola vez', async t => {
  const secret='fake-signature-for-testing';
  const options={env:{DEMO_MODE:'1',STRIPE_SECRET_KEY:'sk_test_mock',STRIPE_WEBHOOK_SECRET:secret,APP_ORIGIN:'http://localhost:5173',STRIPE_PRICE_ID:'price_test'},
    network:async (_,args)=> {
      assert.ok(['payment','subscription'].includes(args.body.get('mode')));
      return new Response(JSON.stringify({id:'cs_test_fixture',url:'https://checkout.stripe.com/test-fixture'}),{status:200});
    }};
  const api=await harness(t,options);
  const [,data]=await api(reserve,{body:input});
  const booking=data.reservation;
  assert.equal(data.checkout,'stripe-test');
  assert.equal((await api(reserve+'/'+booking.id+'/pay-demo',{method:'POST',extra:{'x-reservation-token':booking.token}}))[0],404);
  const makeEvent=(type,metadata,overrides={})=>JSON.stringify({
    id:'evt_'+metadata.booking,type,data:{object:{id:'cs_test_fixture',mode:'payment',payment_status:'paid',amount_total:booking.deposit,currency:'usd',metadata,...overrides}}
  });
  const raw=makeEvent('checkout.session.completed',{tenant:slug,booking:booking.id});
  const signature=body=>'t='+now/1000+',v1='+createHmac('sha256',secret).update(now/1000+'.'+body).digest('hex');
  assert.throws(()=>stripeEvent(Buffer.from(raw),signature(raw)+'00',secret,now),/Firma inválida/);
  const [,bad]=await api('/webhooks/stripe',{method:'POST',raw,extra:{'stripe-signature':'t=0,v1=invalid'}});
  assert.match(bad.error,/Firma/);
  assert.equal((await api('/webhooks/stripe',{method:'POST',raw,extra:{'stripe-signature':signature(raw)}}))[0],200);
  assert.equal((await api('/webhooks/stripe',{method:'POST',raw,extra:{'stripe-signature':signature(raw)}}))[0],200);
  const [,paid]=await api(reserve+'/'+booking.id,{extra:{'x-reservation-token':booking.token}});
  assert.equal(paid.status,'confirmed');
  assert.equal(paid.loyalty.points,18);
});

test('cola reclama y reintenta con clave estable', async () => {
  const store=memoryStore();
  await store.edit(slug,state=>{
    state.bookings.push({id:'job-booking',status:'confirmed',start:'2027-01-04T14:00:00.000Z'});
    state.notifications.push({id:'job-one',bookingId:'job-booking',channel:'email',recipient:'test@example.test',dueAt:'2027-01-04T12:00:00.000Z',status:'pending',attempts:0});
  });
  const seen=[];
  const deliver=async task=>{seen.push(task.id);if(seen.length===1)throw Error('indisponible');return 'delivered';};
  const parallel=await Promise.all([runReminders(store,deliver,now),runReminders(store,deliver,now)]);
  assert.equal(parallel.reduce((a,b)=>a+b),1);
  assert.equal(await runReminders(store,deliver,now+5*60_000),1);
  assert.deepEqual(seen,['job-one','job-one']);
  assert.equal((await store.get(slug)).notifications[0].status,'delivered');
});

test('alta protegida, token individual y rechazo de duplicados', async t => {
  const key='prueba-alta-solo-local-agendapro';
  const api=await harness(t,{env:{DEMO_MODE:'1',PROVISIONING_TOKEN:key}});
  const body={slug:'estudio-nuevo',name:'Estudio Nuevo',tagline:'Reserva con tiempo',professional:'Julia Ruiz',service:'Servicio inicial',minutes:45,cents:2500};
  assert.equal((await api('/businesses',{body}))[0],403);
  const extra={authorization:'Bearer '+key};
  const [code,created]=await api('/businesses',{body,extra});
  assert.equal(code,201);
  assert.equal(created.business.services[0].minutes,45);
  assert.ok(created.adminToken.length>=40);
  const [,publicBusiness]=await api('/businesses/estudio-nuevo');
  assert.equal(publicBusiness.adminHash,undefined);
  assert.equal((await api('/businesses/estudio-nuevo/admin',{extra:headers}))[0],401);
  assert.equal((await api('/businesses/estudio-nuevo/admin',{extra:{authorization:'Bearer '+created.adminToken}}))[0],200);
  assert.equal((await api('/businesses',{body,extra}))[0],409);
});

test('el modo demo no envía avisos y los adaptadores usan destinos configurados', async () => {
  const env={RESEND_API_KEY:'prueba-resend',RESEND_FROM:'Agenda <demo@example.test>',WHATSAPP_ACCESS_TOKEN:'prueba-wa',
    WHATSAPP_GRAPH_VERSION:'v25.0',WHATSAPP_PHONE_NUMBER_ID:'123',WHATSAPP_TEMPLATE:'cita'};
  const base={id:'notice-1',business:'Salón',startsAt:'2027-01-04T14:00:00.000Z'};
  const calls=[];
  const transport=async (url,args)=>{calls.push({url:String(url),data:JSON.parse(args.body)});return {ok:true};};
  assert.equal(await notificationSender({...env,DEMO_MODE:'1'},transport)({...base,channel:'email',recipient:'demo@example.test'}),'simulated');
  assert.equal(calls.length,0);
  const deliver=notificationSender(env,transport);
  assert.equal(await deliver({...base,channel:'email',recipient:'demo@example.test'}),'accepted');
  assert.equal(await deliver({...base,channel:'whatsapp',recipient:'+50760001234'}),'accepted');
  assert.equal(calls[0].url,'https://api.resend.com/emails');
  assert.equal(calls[1].url,'https://graph.facebook.com/v25.0/123/messages');
  assert.equal(calls[1].data.template.components[0].parameters.length,2);
});

test('portal usa cliente autorizado y Stripe de prueba puede enrutar a un Connect específico', async () => {
  const calls=[];
  const settings={STRIPE_SECRET_KEY:'sk_test_mock',STRIPE_WEBHOOK_SECRET:'fake',APP_ORIGIN:'https://demo.example.test',
    STRIPE_CONNECT_ACCOUNTS:JSON.stringify({[slug]:'acct_demo'})};
  const stripe=stripeProvider(settings,async (url,args)=>{
    calls.push({url,params:args.body});
    return {ok:true,json:async()=>({url:'https://example.test/stripe'})};
  });
  await stripe.deposit(slug,{deposit:325,id:'reservation-1',holdUntil:'2027-01-04T14:35:00Z'},'usd');
  assert.equal(calls[0].params.get('payment_intent_data[transfer_data][destination]'),'acct_demo');
  await stripe.portal(slug,'cus_demo');
  assert.equal(calls[1].url,'https://api.stripe.com/v1/billing_portal/sessions');
  assert.equal(calls[1].params.get('customer'),'cus_demo');
  assert.throws(()=>stripeProvider({...settings,STRIPE_SECRET_KEY:'sk_live_inactive',STRIPE_LIVE:'1',DEMO_MODE:'1'}),/demo/);
});
