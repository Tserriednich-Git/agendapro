import { memoryStore, postgresStore } from './store.mjs';
import { createAgendaServer } from './server.mjs';

const store = process.env.DATABASE_URL ? await postgresStore(process.env.DATABASE_URL) : memoryStore();
const { server, clock } = createAgendaServer({ store });
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
  console.log('AgendaPro escucha en el puerto', server.address().port);
});
const timer = setInterval(() => clock().catch(error => console.error('Recordatorios:', error.name)), 60_000);
timer.unref();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  clearInterval(timer);
  server.close(async () => { await store.close(); });
});
