// Runs every ledger integrity check. Exit code 1 when anything does not match.
import { q, pool } from '../server/db.js'; import { integrity } from '../server/ledger.js';
const r = await integrity({ q }); for (const c of r) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.en}${c.ok ? '' : ' ' + JSON.stringify(c.rows).slice(0, 500)}`); const n = await q("select (select count(*) from trips) trips, (select count(*) from ledger_journals) journals, (select count(*) from files) files"); console.log(n[0]); await pool.end(); process.exit(r.every((c) => c.ok) ? 0 : 1);
