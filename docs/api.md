# API de AgendaPro

Los importes se expresan en centavos. Las fechas de calendario usan YYYY-MM-DD y las marcas de tiempo se devuelven en UTC. Un error incluye una propiedad JSON llamada error.

| Método | Ruta | Uso |
|---|---|---|
| GET | /api/health | Verifica el backend y su modo de pagos |
| GET | /api/businesses | Lista los negocios de la demo |
| POST | /api/businesses | Da de alta un negocio con autorización de aprovisionamiento. Devuelve el token administrativo una sola vez |
| GET | /api/businesses/:slug | Obtiene el catálogo y la marca del negocio |
| GET | /api/businesses/:slug/availability | Consulta date, serviceId y professionalId |
| POST | /api/businesses/:slug/reservations | Retiene un horario. Devuelve el token de reserva y, cuando corresponde, el enlace Stripe |
| GET | /api/businesses/:slug/reservations/:id | Devuelve el estado y, si corresponde, la tarjeta digital |
| POST | /api/businesses/:slug/reservations/:id/pay-demo | Simula la confirmación del depósito |
| GET | /api/businesses/:slug/admin | Devuelve reservas, bloqueos, avisos y suscripción del negocio |
| POST | /api/businesses/:slug/admin/blocks | Registra date, professionalId, from, to y note |
| PATCH | /api/businesses/:slug/admin/branding | Actualiza name, tagline y color |
| PATCH | /api/businesses/:slug/admin/hours | Guarda professionalId, start, end y days, con días del 0 al 6 separados por comas |
| POST | /api/businesses/:slug/admin/coupons | Crea o actualiza code, percent y pointsCost |
| POST | /api/businesses/:slug/admin/subscription | Activa un plan simulado o crea una sesión Stripe |
| POST | /api/businesses/:slug/admin/billing-portal | Abre el portal de suscripción y facturas de Stripe |
| POST | /api/businesses/:slug/admin/reminders | Procesa los avisos de prueba del negocio |
| POST | /api/webhooks/stripe | Valida la firma Stripe y concilia el evento |

El panel requiere Authorization: Bearer <token de negocio>. Las operaciones sobre una reserva requieren X-Reservation-Token. Para iniciar una cita, envía date, slot, serviceId, professionalId, client y email. Opcionalmente incluye coupon, loyaltyToken, emailOptIn, whatsappOptIn y phone en formato internacional.

El alta usa Authorization: Bearer <PROVISIONING_TOKEN> y recibe slug, name, tagline, color, professional, service, minutes y cents. El token administrativo generado no vuelve a mostrarse.
