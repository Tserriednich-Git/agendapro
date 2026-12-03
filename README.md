# AgendaPro

Reservas por profesional para barberías, clínicas y salones. El portafolio incluye tres negocios y datos de demostración separados, una página pública por negocio y un panel de administración.

## Levantarlo

Con Docker y Docker Compose, ejecuta:

~~~bash
docker compose up --build
~~~

Abre http://localhost:3000. La aplicación crea los tres negocios si no existen y conserva los cambios en un volumen de PostgreSQL.

Con Node.js 24 y npm, ejecuta npm ci una vez y después npm run dev. Abre http://localhost:3000. Este modo usa memoria y pagos simulados de forma predeterminada. Para usar PostgreSQL con el servidor local, define DATABASE_URL antes de arrancar. npm run seed es idempotente y requiere DATABASE_URL.

## Recorrido de la demo

1. Selecciona Barbería Norte, Clínica Brisa o Salón Ámbar. Las citas se muestran en hora de Panamá.
2. Elige un servicio, profesional y horario. Puedes aplicar HOLA10 para comprobar descuentos.
3. Escribe datos ficticios, acepta un canal de recordatorio si quieres probarlo y pulsa **Continuar al depósito**. Mientras esperas se retiene la franja.
4. Pulsa **Simular pago**. Al confirmarse se emite una tarjeta digital para un cliente nuevo o para quien presentó la tarjeta existente.
5. En **Administración**, el modo demo selecciona el token de ese negocio. Comprueba la reserva, registra un bloqueo, personaliza la página y activa un plan simulado. Las reservas y los bloqueos no pueden superponerse para un mismo profesional.
6. Para probar un recordatorio que ya está vencido, elige una cita dentro de las siguientes 24 horas y procesa los avisos de prueba. Ningún mensaje externo sale en el modo predeterminado.

## Arquitectura

- Interfaz React compilada con Webpack y API REST de Node. El mismo servidor entrega el frontend compilado en Docker.
- PostgreSQL guarda una fila documental por negocio. Una transacción con bloqueo de fila serializa las mutaciones de ese negocio para impedir la doble reserva. El tamaño y la granularidad funcionan para una demo pequeña. Un despliegue de mayor volumen requeriría tablas normalizadas para reservas, clientes, dinero y trabajos.
- Los endpoints públicos exponen catálogos y disponibilidad. Un token vinculado a un negocio protege su administración y un token separado protege cada reserva. El servidor no expone las tarjetas de otros clientes por correo. Los canjes por puntos requieren el token de la tarjeta.
- Los avisos consentidos van a una cola persistente. El worker los reclama con una concesión temporal e intenta la entrega hasta tres veces. El adaptador HTTP envía una clave estable de idempotencia. El receptor debe deduplicarla.
- Stripe Checkout en modo prueba permite generar un depósito y una suscripción. La confirmación depende de un webhook firmado y deduplicado. Una liquidación tardía que ya no se pueda aplicar a la reserva queda marcada para revisión.

## Stripe y avisos

Configura APP_ORIGIN con la URL que abrirá la persona usuaria. El modo predeterminado de Stripe acepta claves sk_test_. Define STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET y STRIPE_PRICE_ID como precio recurrente del mismo entorno. En Stripe registra los eventos checkout.session.completed, checkout.session.expired, customer.subscription.updated y customer.subscription.deleted en la ruta /api/webhooks/stripe. Para desarrollo local puedes reenviar eventos con Stripe CLI mediante stripe listen --forward-to localhost:3000/api/webhooks/stripe. Activa el portal de clientes en Stripe para gestionar las facturas desde el panel.

Para un despliegue con cobros reales, configura STRIPE_LIVE=1 y DEMO_MODE=0, una clave sk_live_, su secreto de webhook, APP_ORIGIN con HTTPS y un precio recurrente activo. Los depósitos requieren una cuenta Connect activa y asignada a cada negocio mediante el JSON STRIPE_CONNECT_ACCOUNTS. La aplicación se niega a abrir un depósito real para un negocio sin cuenta asignada. El alta y la revisión de cuentas Connect se completan en Stripe. Usa pruebas antes de habilitar transacciones reales. [Checkout Connect](https://docs.stripe.com/connect/destination-charges.md?platform=web&ui=stripe-hosted) · [Portal de clientes](https://docs.stripe.com/api/customer_portal/sessions/create)

Los recordatorios reales requieren DEMO_MODE=0. Configura RESEND_API_KEY y RESEND_FROM para correo, o WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_GRAPH_VERSION y WHATSAPP_TEMPLATE para WhatsApp. La plantilla aprobada debe aceptar dos parámetros de cuerpo en orden, nombre del negocio y fecha de la reserva. WHATSAPP_LANGUAGE indica su idioma. Como alternativa, EMAIL_WEBHOOK_URL y WHATSAPP_WEBHOOK_URL permiten conectarse a una pasarela HTTPS y tienen prioridad sobre los proveedores directos. El receptor obtiene id, channel, destination, startsAt, business y template. Sin proveedor el aviso se simula. El panel distingue el estado aceptado por el proveedor de una confirmación final de entrega. [Resend](https://resend.com/docs/api-reference/emails/send-email) · [Plantillas de WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview)

## Despliegue y límites

El Dockerfile sirve el proyecto en el puerto 3000. Define DATABASE_URL con tu PostgreSQL persistente. Para acceso remoto, despliega detrás de HTTPS y define DEMO_MODE=0. Pasa tokens de administración distintos de al menos 24 caracteres para los negocios de seed mediante ADMIN_TOKENS, o activa el alta de negocios con PROVISIONING_TOKEN de al menos 24 caracteres. El alta genera un token administrativo por negocio y guarda únicamente su huella. Copia las variables de .env.example fuera de control de versiones. La disponibilidad está fijada a hora de Panamá. Los secretos reales y la verificación de las cuentas conectadas son responsabilidad del entorno de despliegue.

Los datos de Stripe reales, las credenciales de WhatsApp/correo y la publicación remota no forman parte de la verificación local. No publiques la configuración demo en Internet como un servicio de confianza.

## Calidad y colaboración

- npm test comprueba aislamiento, doble reserva, bloqueos, marca, descuentos, tarjeta, pagos simulados, firmas Stripe de prueba con transporte simulado y reintentos de la cola.
- Para probar PostgreSQL real, define TEST_DATABASE_URL apuntando a una base de pruebas desechable y ejecuta npm test. La prueba modifica los datos de Barbería Norte y solo corresponde a una base de pruebas.
- npm run build compila la interfaz React.
- La CI ejecuta las pruebas contra PostgreSQL 17 y verifica el build.
- Usa Conventional Commits, por ejemplo feat(booking): reserve an available slot y fix(payments): verify signed events.

Consulta [la API](docs/api.md).
