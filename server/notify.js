// In-app notifications plus a web-push outbox with retries. A push failure can never affect a trip or a payment.
import * as webpush from 'web-push'; import { config } from './config.js'; import { q, one } from './db.js'; import { emit } from './events.js';
const pushOn = !!(config.vapidPublic && config.vapidPrivate && config.vapidSubject); if (pushOn) webpush.setVapidDetails(config.vapidSubject, config.vapidPublic, config.vapidPrivate);
export async function notify(c, toType, toId, kind, [title_ar, title_en], [body_ar, body_en] = ['', ''], data = {}) {
  const n = await c.one('insert into notifications(to_type,to_id,kind,title_ar,title_en,body_ar,body_en,data) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [toType, toId, kind, title_ar, title_en, body_ar, body_en, data]);
  await emit(c, `${toType}:${toId}`, 'notification', { id: n.id, kind, title_ar, title_en, body_ar: body_ar.slice(0, 300), body_en: body_en.slice(0, 300), ...data });
}
export async function pushOutbox(send = webpush.sendNotification) {
  if (!pushOn && send.name !== 'testSend') { await q("update notifications set push_status='none' where push_status='pending'"); return 0; }
  const rows = await q("update notifications set attempts=attempts+1, next_try_at=now()+ (power(3,attempts+1)*10) * interval '1 second' where id in (select id from notifications where push_status='pending' and next_try_at<=now() order by id limit 100 for update skip locked) returning *");
  for (const n of rows) {
    const subs = await q('select * from push_subscriptions where scope=$1 and user_id=$2', [n.to_type, n.to_id]); if (!subs.length) { await q("update notifications set push_status='none' where id=$1", [n.id]); continue; }
    const lang = (await one(`select lang from ${n.to_type === 'driver' ? 'drivers' : 'customers'} where id=$1`, [n.to_id]))?.lang === 'en' ? 'en' : 'ar'; let ok = false;
    for (const s of subs) { try { await send({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify({ title: n['title_' + lang], body: n['body_' + lang], kind: n.kind, data: n.data }), { TTL: ['offer', 'arrived'].includes(n.kind) ? 60 : 3600, urgency: 'high', timeout: 8000 }); ok = true; } catch (e) { if ([404, 410].includes(e.statusCode)) await q('delete from push_subscriptions where id=$1', [s.id]); } }
    if (ok) await q("update notifications set push_status='sent' where id=$1", [n.id]); else if (n.attempts >= 5) await q("update notifications set push_status='failed' where id=$1", [n.id]);
  } return rows.length;
}
