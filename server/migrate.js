// Forward-only migrations. Each file runs once in its own transaction; a lock stops two servers migrating together.
import fs from 'node:fs'; import path from 'node:path'; import { pool, tx } from './db.js';
import { syncReference } from './reference.js';
export async function migrate(log = () => {}) {
  const cl = await pool.connect();
  try {
    await cl.query('select pg_advisory_lock(770077)');
    await cl.query('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())');
    const done = new Set((await cl.query('select name from schema_migrations')).rows.map((r) => r.name)); const dir = path.join(import.meta.dirname, 'migrations');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (done.has(f)) continue; log('migrating ' + f);
      try { await cl.query('begin'); await cl.query(fs.readFileSync(path.join(dir, f), 'utf8')); await cl.query('insert into schema_migrations(name) values ($1)', [f]); await cl.query('commit'); } catch (e) { await cl.query('rollback'); throw e; }
    }
    await tx(syncReference);
  } finally { await cl.query('select pg_advisory_unlock(770077)').catch(() => {}); cl.release(); }
}
if (process.argv[1] === import.meta.filename) { await migrate(console.log); console.log('database is up to date'); await pool.end(); }
