// Create the first Super Admin:  ADMIN_EMAIL=... ADMIN_PASSWORD=... ADMIN_NAME=... npm run create-admin
import { pool, one, q } from '../server/db.js'; import { hashPassword, passwordProblem } from '../server/auth.js';
const { ADMIN_EMAIL: email, ADMIN_PASSWORD: pw, ADMIN_NAME: name = 'المالك' } = process.env; const p = passwordProblem(pw); if (!email || p) { console.error(!email ? 'ADMIN_EMAIL is required' : p[1]); process.exit(1); }
const r = await one("select id from roles where key='super_admin'"); if (!r) { console.error('Run "npm run migrate" first'); process.exit(1); }
if (await one('select 1 from admin_users where email=$1', [email.toLowerCase()])) { console.error('This email already exists'); process.exit(1); }
await q('insert into admin_users(name,email,pass_hash,role_id) values ($1,$2,$3,$4)', [name, email.toLowerCase(), await hashPassword(pw), r.id]); console.log('Super admin created:', email); await pool.end();
