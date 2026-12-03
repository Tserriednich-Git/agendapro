import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postgresStore } from '../src/store.mjs';
import { makeBooking, seed, businessSeeds } from '../src/model.mjs';

test('PostgreSQL serializa reservas concurrentes por negocio y conserva el aislamiento', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
  const store=await postgresStore(process.env.TEST_DATABASE_URL);
  t.after(()=>store.close());
  const slug='barberia-norte';
  await store.edit(slug,state=>Object.assign(state,seed(businessSeeds[0])));
  const input={serviceId:'bn-s0',professionalId:'bn-p0',date:'2027-01-04',slot:'2027-01-04T14:00:00.000Z',
    client:'Integración PG',email:'pg@example.test'};
  const now=Date.parse('2027-01-04T13:00:00Z');
  const results=await Promise.allSettled(Array.from({length:6},()=>store.edit(slug,state=>makeBooking(state,input,{now}))));
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.ok(results.filter(item=>item.status==='rejected').every(item=>item.reason.status===409));
  assert.equal((await store.get(slug)).bookings.length,1);
  assert.equal((await store.get('salon-ambar')).bookings.some(item=>item.email===input.email),false);
  await store.edit(slug,state=>Object.assign(state,seed(businessSeeds[0])));
});
