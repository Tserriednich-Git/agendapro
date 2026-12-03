import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

const defaults = { 'barberia-norte': 'demo-barberia', 'clinica-brisa': 'demo-clinica', 'salon-ambar':'demo-salon' };
const pageParams = new URLSearchParams(location.search);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone:'America/Panama' });
const dayAfter = (day, amount) => new Date(Date.parse(day + 'T12:00:00Z') + amount * 86400000).toISOString().slice(0, 10);
const futureDay = () => {
  let date = dayAfter(today(), 1);
  if (new Date(date + 'T12:00:00Z').getUTCDay() === 0) date = dayAfter(date, 1);
  return date;
};
const labelDay = date => new Intl.DateTimeFormat('es-PA', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' }).format(new Date(date + 'T12:00:00Z'));
const hours = timestamp => new Date(timestamp).toLocaleTimeString('es-PA', { timeZone:'America/Panama', hour:'2-digit', minute:'2-digit', hour12:false });
const money = cents => new Intl.NumberFormat('es-PA', { style:'currency', currency:'USD' }).format(cents / 100);
const reservationLocal = key => 'agendapro.res.' + key;
function stash(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
function recall(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
async function request(path, { body, token, reservation, method = body ? 'POST' : 'GET', signal } = {}) {
  const response = await fetch('/api' + path, { method, signal, headers: {
    ...(body ? { 'content-type':'application/json' } : {}), ...(token ? { authorization:'Bearer ' + token } : {}),
    ...(reservation ? { 'x-reservation-token':reservation } : {})
  }, ...(body ? { body:JSON.stringify(body) } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || 'No se pudo completar la acción.');
  return value;
}
const pathFor = business => '/businesses/' + business.slug;
const errorText = error => error.name === 'AbortError' ? '' : error.message;

function App() {
  const [all, setAll] = useState([]), [health, setHealth] = useState(null), [error, setError] = useState('');
  const [slug, choose] = useState(pageParams.get('negocio') || 'barberia-norte');
  const [view, setView] = useState('public');
  useEffect(() => {
    Promise.all([request('/businesses'), request('/health')])
      .then(([catalog, status]) => { setAll(catalog); setHealth(status); })
      .catch(error => setError(error.message));
  }, []);
  const business = all.find(item => item.slug === slug) || all[0];
  const update = updated => setAll(previous => previous.map(item => item.slug === updated.slug ? updated : item));
  function selectBusiness(event) {
    const selected = event.target.value;
    choose(selected);
    history.replaceState(null, '', '/?negocio=' + selected);
  }
  return <div className="workspace">
    <header className="top"><div className="brand"><div className="brand-mark" aria-hidden="true">◫</div>Agenda<span>Pro</span></div>
      <nav aria-label="Vistas"><button className={view==='public'?'active':''} aria-current={view==='public'?'page':undefined} onClick={()=>setView('public')}>Reservar</button>
      <button className={view==='admin'?'active':''} aria-current={view==='admin'?'page':undefined} onClick={()=>setView('admin')}>Administración</button>
      {health?.onboarding&&<button className={view==='onboard'?'active':''} aria-current={view==='onboard'?'page':undefined} onClick={()=>setView('onboard')}>Alta</button>}</nav>
      <div className="business-switch"><label htmlFor="business">Negocio</label><select id="business" value={business?.slug ?? slug} onChange={selectBusiness}>
        {all.map(item=><option value={item.slug} key={item.slug}>{item.name}</option>)}
      </select></div>
    </header>
    {error ? <main className="container"><p className="error" role="alert">{error}</p></main> : view==='onboard' ?
      <Onboarding onCreate={item=>{setAll(previous=>[...previous,item]);choose(item.slug);history.replaceState(null,'','/?negocio='+item.slug);}}/> :
      !business ? <main className="container"><p role="status">Cargando agenda…</p></main> :
      view==='public' ? <Booking key={business.slug} business={business} paymentMode={health?.payments}/> :
      <Admin key={business.slug} business={business} demo={health?.demo} onChange={update}/>}
  </div>;
}

function Onboarding({onCreate}) {
  const [result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function submit(event) {
    event.preventDefault();
    if(busy)return;
    const { platform, dollars, ...body } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);setError('');
    try {
      const created=await request('/businesses',{token:platform,body:{...body,cents:Math.round(Number(dollars)*100)}});
      setResult(created);onCreate(created.business);
    } catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  return <main className="container"><Card title="Alta de negocio">
    {error&&<p className="error" role="alert">{error}</p>}
    {result?<div className="notice" role="status"><strong>{result.business.name} ya está disponible.</strong><p>Guarda el token de administración antes de cambiar de vista.</p>
      <code style={{overflowWrap:'anywhere'}}>{result.adminToken}</code></div>:<form className="stack" onSubmit={submit}>
      <label>Token de aprovisionamiento<input type="password" name="platform" required autoComplete="off"/></label>
      <div className="form-grid">
        <label>Nombre visible<input name="name" required minLength={2} maxLength={85}/></label>
        <label>Identificador de la página<input name="slug" required minLength={2} maxLength={40} pattern="[a-z0-9\-]+" /></label>
        <label>Descripción<input name="tagline" required minLength={2} maxLength={85}/></label>
        <label>Color<input name="color" type="color" defaultValue="#8cc9ae"/></label>
        <label>Servicio inicial<input name="service" required minLength={2} maxLength={85}/></label>
        <label>Profesional<input name="professional" required minLength={2} maxLength={85}/></label>
        <label>Duración (minutos)<input name="minutes" type="number" step="15" min="15" max="240" defaultValue="30" required/></label>
        <label>Precio (USD)<input name="dollars" type="number" min="5" max="1000" step=".01" required/></label>
      </div><button className="button" disabled={busy}>Crear negocio</button>
    </form>}
  </Card></main>;
}

function Hero({business}) {
  return <section className="hero" style={{'--tenant':business.color}}><div className="hero-copy">
    <div className="hero-icon" aria-hidden="true">{business.icon}</div><h1>{business.name}</h1><p>{business.tagline}</p>
    <span className="hero-meta"><i/> Reserva en línea · Hora de Panamá</span></div>
    <div className="art" aria-hidden="true"><div className="orbit outer"/><div className="orbit inner"/><div className="art-grid"/>
      <div className="floating-cal"><div className="cal-head"><b/><b/></div>
        <div className="cal-cells">{Array.from({length:12},(_,i)=><span key={i} className={i===5?'booked':''}>{i===5?'✓':''}</span>)}</div>
      </div><span className="art-spark left">✧</span><span className="art-spark right">✦</span></div>
  </section>;
}
function Card({ number, title, children }) {
  return <section className="panel"><div className="section-head">{number&&<span className="number" aria-hidden="true">{number}</span>}<h2>{title}</h2></div>{children}</section>;
}
function Booking({ business, paymentMode }) {
  const [service, setService] = useState(business.services[0].id);
  const [professional, setProfessional] = useState(business.professionals[0].id);
  const [date, setDate] = useState(futureDay), [selected, setSelected] = useState('');
  const [slots, setSlots] = useState([]), [availableState, setAvailableState] = useState('loading'), [error, setError] = useState('');
  const [reservation, setReservation] = useState(()=>recall(reservationLocal(business.slug)));
  const [card, setCard] = useState(()=>recall('agendapro.card.' + business.slug));
  const [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const item = business.services.find(value=>value.id===service);
  const root = pathFor(business);
  useEffect(()=>{
    const ctrl = new AbortController();
    setAvailableState('loading');
    setSelected('');
    const query = new URLSearchParams({date, serviceId:service, professionalId:professional});
    request(root + '/availability?' + query, {signal:ctrl.signal}).then(values=>{
      setSlots(values); setAvailableState('ready');
    }).catch(error=>{ if (error.name!=='AbortError') {setSlots([]);setAvailableState('error');setError(errorText(error));} });
    return ()=>ctrl.abort();
  },[root,date,service,professional,refresh]);
  useEffect(()=>{
    if (!reservation?.id || !reservation?.token) return;
    if (reservation.status==='confirmed' && reservation.loyalty) return;
    const ctrl = new AbortController();
    function check() {
      request(root + '/reservations/' + reservation.id,{ reservation:reservation.token, signal:ctrl.signal }).then(result=>{
        const data={...reservation,...result};
        setReservation(previous=> previous?.id===data.id ? data : previous);
        stash(reservationLocal(business.slug),data);
        if (result.loyalty) { stash('agendapro.card.' + business.slug,result.loyalty);setCard(result.loyalty); }
      }).catch(error=>{ if (error.name!=='AbortError' && pageParams.has('pago')) setError(errorText(error)); });
    }
    check();
    const timer=pageParams.has('pago')&&reservation.status==='held' ? setInterval(check,3500) : null;
    return ()=>{ ctrl.abort(); if(timer)clearInterval(timer); };
  },[root,business.slug,reservation?.id,reservation?.token,reservation?.status]);
  async function book(event) {
    event.preventDefault();
    if (!selected) {setError('Elige un horario disponible.');return;}
    const form = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const value=await request(root+'/reservations',{body:{date,serviceId:service,professionalId:professional,slot:selected,
        client:form.get('client'),email:form.get('email'),phone:form.get('phone'),coupon:form.get('coupon'),
        loyaltyToken:form.get('loyaltyToken') || card?.card, emailOptIn:form.has('emailOptIn'),whatsappOptIn:form.has('whatsappOptIn')}});
      setReservation(value.reservation); stash(reservationLocal(business.slug),value.reservation);
      if(value.url)location.assign(value.url);
    } catch(error) { setError(error.message); setRefresh(value=>value+1); }
    finally{setBusy(false);}
  }
  async function pay() {
    setError('');setBusy(true);
    try {
      const paid=await request(root+'/reservations/'+reservation.id+'/pay-demo',{method:'POST',reservation:reservation.token});
      const data={...reservation,...paid};setReservation(data);stash(reservationLocal(business.slug),data);
    } catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  const dates = Array.from({length:5},(_,i)=>dayAfter(date,i-2));
  return <main className="container">
    <Hero business={business}/>
    {error&&<p className="error" role="alert">{error}</p>}
    {reservation&&<section className={'receipt '+reservation.status} aria-live="polite">
      <span className="receipt-icon" aria-hidden="true">{reservation.status==='confirmed'?'✓':'◷'}</span>
      <div><h2>{reservation.status==='confirmed'?'Reserva confirmada':reservation.status==='cancelled'?'Retención cancelada':'Pendiente de depósito'}</h2>
        <p>{labelDay(reservation.date)} · {hours(reservation.start)} · Depósito {money(reservation.deposit)}</p>
        {reservation.loyalty&&<details><summary>Tarjeta digital · {reservation.loyalty.points} puntos</summary><output>{reservation.loyalty.card}</output></details>}
      </div>
      {reservation.status==='held'&&paymentMode==='simulated'&&<button className="button" onClick={pay} disabled={busy}>Simular pago</button>}
      <button className="quiet" onClick={()=>{setReservation(null);stash(reservationLocal(business.slug),null);setRefresh(value=>value+1);}}>Ocultar</button>
    </section>}
    <div className="booking-grid">
      <form id="booking" onSubmit={book} className="stack">
        <Card number="1" title="Elige un servicio"><div className="service-grid">{business.services.map(value=><button type="button" onClick={()=>setService(value.id)}
          key={value.id} className={'choice '+(service===value.id?'selected':'')} aria-pressed={service===value.id}>
          <span className="radio"/><strong>{value.name}</strong><small>{value.minutes} min</small><b>{money(value.cents)}</b></button>)}</div></Card>
        <Card number="2" title="Profesional y horario"><div className="schedule-controls"><label>Profesional<select value={professional} onChange={event=>setProfessional(event.target.value)}>
          {business.professionals.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label><label>Fecha<input required type="date" min={today()} value={date} onChange={event=>event.target.value&&setDate(event.target.value)}/></label></div>
        <div className="days" aria-label="Fechas próximas">{dates.map(value=><button type="button" disabled={value<today()} className={value===date?'day selected':'day'}
          onClick={()=>setDate(value)} key={value} aria-pressed={date===value}>{labelDay(value)}</button>)}</div>
        {availableState==='loading' ? <p role="status">Consultando horarios…</p> : slots.length ? <div className="slots">
          {slots.map(slot=><button key={slot} type="button" className={slot===selected?'slot selected':'slot'} aria-pressed={selected===slot} onClick={()=>setSelected(slot)}>{hours(slot)}</button>)}
        </div> : <p className="muted" role="status">No quedan horarios en esta fecha.</p>}</Card>
        <Card number="3" title="Tus datos"><div className="form-grid"><label>Nombre<input autoComplete="name" name="client" placeholder="Tu nombre" required maxLength={70} minLength={2}/></label>
          <label>Correo<input name="email" type="email" autoComplete="email" placeholder="tu@email.com" required maxLength={160}/></label>
          <label>Cupón o código de puntos<input name="coupon" maxLength={29} placeholder="HOLA10"/></label>
          <label>WhatsApp internacional<input name="phone" type="tel" placeholder="+507..." autoComplete="tel"/></label>
          </div><details className="loyalty-input"><summary>Usar una tarjeta de fidelización existente</summary><label>Código de tu tarjeta<input name="loyaltyToken" defaultValue={card?.card||''}/></label></details>
          <label className="check"><input name="emailOptIn" type="checkbox"/> Quiero recordatorio por correo</label>
          <label className="check"><input name="whatsappOptIn" type="checkbox"/> Quiero recordatorio por WhatsApp</label></Card>
      </form>
      <aside><section className="panel summary"><h2>Resumen de reserva</h2><div className="summary-service">{item.name}<span>{item.minutes} min</span></div>
        <dl><div><dt>Profesional</dt><dd>{business.professionals.find(item=>item.id===professional)?.name}</dd></div>
          <div><dt>Fecha</dt><dd>{labelDay(date)}</dd></div><div><dt>Hora</dt><dd>{selected?hours(selected):'Sin seleccionar'}</dd></div>
          <div><dt>Precio base</dt><dd>{money(item.cents)}</dd></div></dl>
        <div className="deposit"><span>Depósito estimado</span><strong>{money(item.deposit)}</strong></div>
        <button type="submit" form="booking" className="button wide" disabled={!selected||busy}>{busy?'Procesando…':'Continuar al depósito'}</button>
        <p className="faint">{paymentMode==='simulated'?'Demostración con pago simulado. No se cobra dinero.':paymentMode==='stripe-live'?'Stripe procesa el depósito.':'Stripe está configurado en modo de prueba.'}</p>
      </section><section className="loyalty-card"><span aria-hidden="true">✦</span><div><h3>Tu tarjeta digital</h3><p>{card?card.points+' puntos disponibles.':'Gana puntos cuando confirmas tus reservas.'}</p></div></section></aside>
    </div>
  </main>;
}

function Admin({business,demo,onChange}) {
  const root=pathFor(business);
  const [token,setToken]=useState(demo?defaults[business.slug]:'');
  const [details,setDetails]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState('');
  async function load(auth=token) {
    setError('');
    try {setDetails(await request(root+'/admin',{token:auth}));}
    catch(error){setDetails(null);setError(error.message);}
  }
  useEffect(()=>{if(demo&&defaults[business.slug])load(defaults[business.slug]);},[root,demo]);
  async function submit(event,section,method='POST'){
    event.preventDefault();setError('');setMessage('');
    const form=Object.fromEntries(new FormData(event.currentTarget));
    try{
      const next=await request(root+'/admin/'+section,{body:form,token,method});
      if (next.url) {location.assign(next.url);return;}
      if(section==='branding')onChange(next);
      await load();
      setMessage(section==='reminders'?'Recordatorios procesados: '+next.processed:'Cambios guardados.');
    }catch(error){setError(error.message);}
  }
  return <main className="container">
    <div className="admin-title"><div><span className="eyebrow">ADMINISTRACIÓN</span><h1>{business.name}</h1></div>
      <form onSubmit={event=>{event.preventDefault();load();}}><label>Token del negocio<input type="password" value={token} onChange={event=>setToken(event.target.value)} required/></label>
      <button className="button">Consultar</button></form></div>
    {error&&<p className="error" role="alert">{error}</p>}{message&&<p className="notice" role="status">{message}</p>}
    {details&&<>
      <section className="metrics"><article><span>Reservas confirmadas</span><strong>{details.bookings.filter(item=>item.status==='confirmed').length}</strong></article>
      <article><span>Depósitos registrados</span><strong>{money(details.bookings.filter(item=>item.status==='confirmed').reduce((sum,item)=>sum+item.deposit,0))}</strong></article>
      <article><span>Clientes con tarjeta</span><strong>{details.loyalty.length}</strong></article><article><span>Suscripción</span><strong className="plan">{details.subscription.status}</strong></article></section>
      <div className="admin-grid"><Card title="Reservas"><div className="table"><table><thead><tr><th>Cliente</th><th>Inicio</th><th>Estado</th><th>Depósito</th></tr></thead>
        <tbody>{details.bookings.map(item=><tr key={item.id}><td>{item.client}</td><td>{labelDay(item.date)} · {hours(item.start)}</td><td>{item.status}</td><td>{money(item.deposit)}</td></tr>)}</tbody></table>
        {!details.bookings.length&&<p className="muted">Aún no hay reservas para este negocio.</p>}</div></Card>
      <Card title="Bloquear horario"><form className="stack" onSubmit={event=>submit(event,'blocks')}>
        <label>Profesional<select name="professionalId">{business.professionals.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label>Fecha<input type="date" name="date" min={today()} defaultValue={futureDay()} required/></label>
        <div className="form-grid"><label>Inicio<input type="time" name="from" defaultValue="12:00" required/></label><label>Fin<input type="time" name="to" defaultValue="13:00" required/></label></div>
        <label>Nota<input name="note" maxLength={100}/></label><button className="button">Bloquear</button>
        <ul className="plain-list">{details.blocks.map(block=><li key={block.id}>{hours(block.start)}–{hours(block.end)} · {block.note||'Bloqueo'}</li>)}</ul></form></Card>
      <Card title="Página pública"><form className="stack" onSubmit={event=>submit(event,'branding','PATCH')}>
        <label>Nombre<input name="name" defaultValue={business.name} required maxLength={85}/></label>
        <label>Descripción<input name="tagline" defaultValue={business.tagline} required maxLength={85}/></label>
        <label>Color<input type="color" name="color" defaultValue={business.color}/></label><button className="button">Actualizar marca</button>
        <a href={'/?negocio='+business.slug}>Abrir página pública</a></form></Card>
      <Card title="Horario semanal"><form className="stack" onSubmit={event=>submit(event,'hours','PATCH')}>
        <label>Profesional<select name="professionalId">{business.professionals.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label>Días desde 0 (domingo) hasta 6 (sábado)<input name="days" defaultValue="1,2,3,4,5,6" required/></label>
        <div className="form-grid"><label>Apertura<input type="time" name="start" defaultValue="09:00" required/></label><label>Cierre<input type="time" name="end" defaultValue="17:00" required/></label></div>
        <button className="button">Guardar horario</button>
        <ul className="plain-list">{details.hours.map(row=><li key={row.id}>{business.professionals.find(person=>person.id===row.id)?.name} · {row.hours.map(period=>period.start+'–'+period.end+' ('+period.days.join(',')+')').join('; ')}</li>)}</ul>
      </form></Card>
      <Card title="Cupones y fidelización"><form className="stack" onSubmit={event=>submit(event,'coupons')}>
        <label>Código<input name="code" minLength={3} maxLength={24} required/></label>
        <div className="form-grid"><label>Descuento (%)<input name="percent" type="number" min="1" max="80" required/></label>
        <label>Costo en puntos<input name="pointsCost" type="number" min="0" max="10000" defaultValue="0" required/></label></div>
        <button className="button">Guardar cupón</button></form>
        <ul className="plain-list">{details.coupons.map(coupon=><li key={coupon.code}>{coupon.code} · {coupon.percent}% · {coupon.pointsCost} puntos</li>)}</ul>
        <ul className="plain-list">{details.loyalty.map(row=><li key={row.email}>{row.name} · {row.points} puntos</li>)}</ul>
      </Card>
      <Card title="Avisos y plan">
        <ul className="plain-list">{details.notifications.map(row=><li key={row.id}>{row.channel} · {row.status}</li>)}</ul>
        <div className="actions"><form onSubmit={event=>submit(event,'subscription')}><button className="button">Activar plan</button></form>
        {details.subscription.portal&&<form onSubmit={event=>submit(event,'billing-portal')}><button className="quiet">Administrar plan y facturas</button></form>}
        {demo&&<form onSubmit={event=>submit(event,'reminders')}><button className="quiet">Procesar avisos de prueba</button></form>}</div></Card></div>
    </>}
  </main>;
}

createRoot(document.getElementById('root')).render(<App/>);
