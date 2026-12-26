import crypto from 'node:crypto'; import { promisify } from 'node:util'; import { config } from './config.js'; import { q, one, tx } from './db.js'; import { ApiError, bad, conflict } from './errors.js'; import { getSettings } from './settings.js'; import { registerReferral } from './promos.js';
const scrypt = promisify(crypto.scrypt); const hmac = (s) => crypto.createHmac('sha256', config.secret).update(s).digest('hex'); const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
export const COOKIE = { customer: 'jk_c', driver: 'jk_d', admin: 'jk_a' }; const TTL_H = { customer: 24 * 90, driver: 24 * 60, admin: 12 };
export async function audit(c, by, action, entity, id, details) { await c.q('insert into audit_logs(actor_type,actor_id,action,entity,entity_id,details,ip) values ($1,$2,$3,$4,$5,$6,$7)', [by.type, by.id || null, action, entity || null, id == null ? null : String(id), details ? JSON.stringify(details) : null, by.ip || null]); }
export async function hashPassword(p) { const s = crypto.randomBytes(16); const h = await scrypt(p, s, 32, { N: 32768, r: 8, p: 1, maxmem: 1e8 }); return `s1$${s.toString('base64')}$${h.toString('base64')}`; }
export async function checkPassword(p, stored) { const [, s, h] = stored.split('$'); const k = await scrypt(p, Buffer.from(s, 'base64'), 32, { N: 32768, r: 8, p: 1, maxmem: 1e8 }); return crypto.timingSafeEqual(k, Buffer.from(h, 'base64')); }
export function passwordProblem(p) { if (typeof p !== 'string' || p.length < 10) return ['كلمة المرور 10 حروف على الأقل', 'Password must be at least 10 characters']; if (!/\d/.test(p) || !/[^\d\s]/.test(p)) return ['كلمة المرور لازم فيها حروف وأرقام', 'Password needs letters and numbers']; return null; }
export const refCode = () => Array.from(crypto.randomBytes(7), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
// ── sessions: random token in an HttpOnly cookie, only its hash in the database ──
export async function createSession(res, scope, userId, req) {
  const token = crypto.randomBytes(32).toString('base64url'); await q("insert into sessions(token_hash,scope,user_id,device,ip,ua,expires_at) values ($1,$2,$3,$4,$5,$6,now()+$7*interval '1 hour')", [hmac(token), scope, userId, req.device, req.ip, String(req.headers['user-agent'] || '').slice(0, 200), TTL_H[scope]]);
  res.appendHeader('Set-Cookie', `${COOKIE[scope]}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_H[scope] * 3600}${config.secureCookies ? '; Secure' : ''}`);
}
export const clearCookie = (res, scope) => res.appendHeader('Set-Cookie', `${COOKIE[scope]}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
export async function authenticate(req, scope) {
  if (!COOKIE[scope]) return null; const m = new RegExp(`(?:^|; )${COOKIE[scope]}=([\\w-]{20,})`).exec(req.headers.cookie || ''); if (!m) return null;
  const s = await one(`update sessions set last_used_at=now() where token_hash=$1 and scope=$2 and revoked_at is null and expires_at>now()${scope === 'admin' ? " and last_used_at>now()-interval '60 minutes'" : ''} returning id, user_id`, [hmac(m[1]), scope]); if (!s) return null;
  if (scope === 'admin') { const u = await one("select a.*, r.key role_key, r.name_ar role_ar, r.name_en role_en, array(select perm from role_permissions where role_id=r.id) perms from admin_users a join roles r on r.id=a.role_id where a.id=$1 and a.status='active'", [s.user_id]); return u && { ...u, perms: new Set(u.perms), scope, session_id: s.id }; }
  const u = await one(`select * from ${scope === 'customer' ? 'customers' : 'drivers'} where id=$1`, [s.user_id]); if (!u) return null; if (scope === 'customer' && u.status !== 'active') return null; return { ...u, scope, session_id: s.id };
}
export const revokeSessions = (c, scope, id) => c.q('update sessions set revoked_at=now() where scope=$1 and user_id=$2 and revoked_at is null', [scope, id]);
// ── OTP ──
const DEMO_CODE = '123456'; const isDemoPhone = (p) => config.demo && /^2499000000\d\d$/.test(p);
async function deliver(phone, code) {
  const P = config.otpProvider; if (P === 'console') { console.log(JSON.stringify({ level: 'info', msg: 'OTP (development only)', phone, code })); return; }
  if (P === 'whatsapp' && config.waToken) { const r = await fetch(`https://graph.facebook.com/v21.0/${config.waPhoneId}/messages`, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${config.waToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'template', template: { name: config.waTemplate, language: { code: config.waLang }, components: [{ type: 'body', parameters: [{ type: 'text', text: code }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }] } }) }); if (!r.ok) throw new Error('whatsapp ' + r.status); return; }
  if (P === 'http' && config.otpHttpUrl) { const r = await fetch(config.otpHttpUrl, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${config.otpHttpToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ to: phone, message: `رمز زول جوكي: ${code}` }) }); if (!r.ok) throw new Error('sms ' + r.status); return; }
  throw new Error('no OTP provider configured');
}
export async function requestOtp(phone, scope, ip) {
  const S = (await getSettings()).otp; const id = await tx(async (c) => {
    await c.run('select pg_advisory_xact_lock(hashtext($1))', [phone]); const u = await c.one("select count(*) filter (where phone=$1) p, count(*) filter (where ip=$2) i, max(created_at) filter (where phone=$1 and scope=$3) last from otp_codes where created_at>now()-interval '1 hour' and (phone=$1 or ip=$2)", [phone, ip, scope]);
    const wait = u.last && !isDemoPhone(phone) ? Math.ceil(S.resend_s - (Date.now() - u.last) / 1000) : 0; if (wait > 0) throw new ApiError(429, 'OTP_WAIT', `انتظر ${wait} ثانية قبل طلب رمز جديد`, `Wait ${wait}s before requesting another code`, { wait }); if (!isDemoPhone(phone) && (u.p >= S.per_phone_hour || u.i >= S.per_ip_hour)) throw new ApiError(429, 'OTP_LIMIT', 'طلبات كتيرة. جرّب بعد ساعة', 'Too many requests. Try again in an hour');
    const code = isDemoPhone(phone) ? DEMO_CODE : String(crypto.randomInt(0, 1e6)).padStart(6, '0'); await c.run('update otp_codes set used_at=now() where phone=$1 and scope=$2 and used_at is null', [phone, scope]); const r = await c.one("insert into otp_codes(phone,scope,code_hash,ip,expires_at) values ($1,$2,$3,$4,now()+$5*interval '1 second') returning id", [phone, scope, hmac(phone + scope + code), ip, S.ttl_s]); return { id: r.id, code };
  });
  if (!isDemoPhone(phone)) try { await deliver(phone, id.code); } catch (e) { await q('update otp_codes set used_at=now() where id=$1', [id.id]); console.error(JSON.stringify({ level: 'error', msg: 'otp delivery', error: e.message })); throw new ApiError(503, 'OTP_UNAVAILABLE', 'تعذّر إرسال رمز التحقق حالياً. جرّب بعد شوية', 'Could not send the verification code right now'); }
  await q('update otp_codes set sent=true where id=$1', [id.id]); return { resend_s: S.resend_s, ttl_s: S.ttl_s };
}
export async function verifyOtp(phone, scope, code) {
  const S = (await getSettings()).otp; const r = await tx(async (c) => { const o = await c.one('select * from otp_codes where phone=$1 and scope=$2 and used_at is null and expires_at>now() order by id desc limit 1 for update', [phone, scope]); if (!o) return 'none'; if (o.attempts >= S.attempts) return 'locked'; if (!same(o.code_hash, hmac(phone + scope + code))) { await c.run('update otp_codes set attempts=attempts+1 where id=$1', [o.id]); return S.attempts - o.attempts - 1 > 0 ? 'wrong' : 'locked'; } await c.run('update otp_codes set used_at=now() where id=$1', [o.id]); return 'ok'; });
  if (r === 'none') throw bad('OTP_EXPIRED', 'الرمز انتهى. اطلب رمز جديد', 'The code has expired. Request a new one'); if (r === 'locked') throw bad('OTP_LOCKED', 'محاولات كتيرة. اطلب رمز جديد', 'Too many attempts. Request a new code'); if (r === 'wrong') throw bad('OTP_WRONG', 'الرمز غير صحيح', 'Incorrect code');
}
// a short-lived signed proof that the phone was verified, used while the new user types a name
export const signTicket = (phone, scope) => { const p = Buffer.from(JSON.stringify({ phone, scope, exp: Date.now() + 15 * 60000 })).toString('base64url'); return p + '.' + hmac('ticket' + p); };
export function readTicket(t, scope) { const [p, s] = String(t || '').split('.'); if (!p || !s || !same(s, hmac('ticket' + p))) throw bad('TICKET', 'ابدأ التسجيل من جديد', 'Start the registration again'); const d = JSON.parse(Buffer.from(p, 'base64url')); if (d.exp < Date.now() || d.scope !== scope) throw bad('TICKET', 'انتهت المهلة. ابدأ من جديد', 'Expired. Start again'); return d.phone; }
export async function registerUser(scope, { phone, name, device, ref, lang, city_id }) {
  return tx(async (c) => { const T = scope === 'customer' ? 'customers' : 'drivers'; const u = await c.one(`insert into ${T}(phone,name,ref_code,signup_device,lang,city_id) values ($1,$2,$3,$4,$5,$6) on conflict (phone) do nothing returning *`, [phone, name, refCode(), device, lang === 'en' ? 'en' : 'ar', city_id || null]); if (!u) throw conflict('EXISTS', 'الرقم مسجّل قبل كده', 'This number is already registered'); await c.run('insert into wallets(owner_type,owner_id) values ($1,$2)', [scope, u.id]); if (scope === 'customer') await registerReferral(c, u, ref); else await c.run("insert into driver_approval_events(driver_id,to_status,by_type,by_id) values ($1,'new','driver',$1)", [u.id]); return u; });
}
// ── TOTP (admin second factor) ──
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; export const newTotp = () => Array.from(crypto.randomBytes(32), (b) => B32[b % 32]).join('');
// Two-step secrets are encrypted at rest with a key derived from APP_SECRET.
const boxKey = crypto.createHash('sha256').update('totp:' + config.secret).digest();
export const seal = (t) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', boxKey, iv); return 'v1.' + Buffer.concat([iv, c.update(t, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url'); };
export const unseal = (t) => { try { const b = Buffer.from(String(t).slice(3), 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', boxKey, b.subarray(0, 12)); d.setAuthTag(b.subarray(-16)); return d.update(b.subarray(12, -16), undefined, 'utf8') + d.final('utf8'); } catch { return newTotp(); /* unreadable after a key change: no code can match */ } };
export function totpAt(secret, step) { let bits = ''; for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', key).update(m).digest(); const o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); }
export function checkTotp(secret, code, last = 0) { const s = Math.floor(Date.now() / 30000); for (const d of [0, -1, 1]) if (s + d > last && same(totpAt(secret, s + d), String(code || ''))) return s + d; return 0; }
export async function adminLogin(email, password, code) {
  const u = await one('select * from admin_users where lower(email)=lower($1)', [email]); const no = () => bad('LOGIN', 'البريد أو كلمة المرور غير صحيحة', 'Wrong email or password');
  if (!u) { await hashPassword(password); throw no(); } if (u.locked_until && u.locked_until > new Date()) throw new ApiError(429, 'LOCKED', 'الحساب مقفول مؤقتاً بسبب محاولات فاشلة. جرّب بعد 15 دقيقة', 'Account temporarily locked. Try again in 15 minutes');
  const fail = () => q("update admin_users set failed=failed+1, locked_until=case when failed+1>=5 then now()+interval '15 minutes' end where id=$1", [u.id]); if (!(await checkPassword(password, u.pass_hash)) || u.status !== 'active') { await fail(); throw no(); }
  if (u.totp_on) { if (!code) throw new ApiError(401, 'TOTP_REQUIRED', 'اكتب رمز تطبيق المصادقة', 'Enter your authenticator code'); const st = checkTotp(unseal(u.totp_secret), code, u.totp_last); if (!st) { await fail(); throw bad('TOTP_WRONG', 'رمز المصادقة غير صحيح', 'Wrong authenticator code'); } await q('update admin_users set totp_last=$2 where id=$1', [u.id, st]); }
  await q('update admin_users set failed=0, locked_until=null, last_login_at=now() where id=$1', [u.id]); return u;
}
