import pg from 'pg'; import { config } from './config.js';
pg.types.setTypeParser(20, Number); pg.types.setTypeParser(1700, Number); pg.types.setTypeParser(1082, (v) => v); // bigint, numeric → number; date → 'YYYY-MM-DD'
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.poolSize, ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined, application_name: 'jockey' });
pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'pg pool', error: e.message })));
export const q = async (sql, p) => (await pool.query(sql, p)).rows;
export const one = async (sql, p) => (await pool.query(sql, p)).rows[0] || null;
/** Transaction with automatic retry on deadlock / serialization failure. `c` has q() and one(). */
export async function tx(fn, tries = 4) {
  for (let i = 1; ; i++) {
    const cl = await pool.connect(); let broken;
    try {
      await cl.query('begin');
      const c = { q: async (s, p) => (await cl.query(s, p)).rows, one: async (s, p) => (await cl.query(s, p)).rows[0] || null, run: (s, p) => cl.query(s, p) };
      const r = await fn(c); await cl.query('commit'); return r;
    } catch (e) {
      try { await cl.query('rollback'); } catch (e2) { broken = e2; }
      if (['40P01', '40001'].includes(e.code) && i < tries) { await new Promise((r) => setTimeout(r, 20 * i + Math.random() * 40)); continue; }
      throw e;
    } finally { cl.release(broken); }
  }
}
