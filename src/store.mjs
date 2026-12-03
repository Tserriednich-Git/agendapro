import { AppError, businessSeeds, seed } from './model.mjs';

export function memoryStore() {
  const rows = new Map(businessSeeds.map(row => [row.slug, seed(row)]));
  return {
    async slugs() { return [...rows.keys()]; },
    async create(state) {
      if (rows.has(state.slug)) throw new AppError(409, 'El identificador ya existe.');
      rows.set(state.slug, structuredClone(state));
    },
    async get(slug) {
      if (!rows.has(slug)) throw new AppError(404, 'Negocio no encontrado.');
      return structuredClone(rows.get(slug));
    },
    async edit(slug, mutate) {
      if (!rows.has(slug)) throw new AppError(404, 'Negocio no encontrado.');
      const next = structuredClone(rows.get(slug));
      const result = mutate(next);
      if (result?.then) throw new TypeError('La mutación tiene que ser síncrona.');
      rows.set(slug, next);
      return result;
    },
    async close() {}
  };
}

export async function postgresStore(url) {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query('CREATE TABLE IF NOT EXISTS agenda_tenants (slug text PRIMARY KEY, state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
    for (const row of businessSeeds) await pool.query('INSERT INTO agenda_tenants (slug,state) VALUES ($1,$2) ON CONFLICT DO NOTHING', [row.slug, seed(row)]);
  } catch (error) { await pool.end(); throw error; }
  return {
    async slugs() { const { rows } = await pool.query('SELECT slug FROM agenda_tenants ORDER BY slug'); return rows.map(row => row.slug); },
    async create(state) {
      const result = await pool.query('INSERT INTO agenda_tenants (slug,state) VALUES ($1,$2) ON CONFLICT DO NOTHING', [state.slug, state]);
      if (!result.rowCount) throw new AppError(409, 'El identificador ya existe.');
    },
    async get(slug) {
      const { rows } = await pool.query('SELECT state FROM agenda_tenants WHERE slug=$1', [slug]);
      if (!rows.length) throw new AppError(404, 'Negocio no encontrado.');
      return rows[0].state;
    },
    async edit(slug, mutate) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT state FROM agenda_tenants WHERE slug=$1 FOR UPDATE', [slug]);
        if (!rows.length) throw new AppError(404, 'Negocio no encontrado.');
        const state = rows[0].state;
        const result = mutate(state);
        if (result?.then) throw new TypeError('La mutación tiene que ser síncrona.');
        await client.query('UPDATE agenda_tenants SET state=$2, updated_at=now() WHERE slug=$1', [slug, state]);
        await client.query('COMMIT');
        return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    close: () => pool.end()
  };
}
