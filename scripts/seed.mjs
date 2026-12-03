import { postgresStore } from '../src/store.mjs';
if (!process.env.DATABASE_URL) throw new Error('Define DATABASE_URL para sembrar PostgreSQL.');
const store = await postgresStore(process.env.DATABASE_URL);
try { console.log('Negocios disponibles:', (await store.slugs()).join(', ')); }
finally { await store.close(); }
