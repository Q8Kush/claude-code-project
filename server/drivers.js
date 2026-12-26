import { q, one, tx } from './db.js'; import { getSettings } from './settings.js'; import { emit } from './events.js'; import { notify } from './notify.js'; import { conflict } from './errors.js'; import { audit } from './auth.js';
export const ACTIVE = "('assigned','driver_arriving','driver_arrived','in_progress')";
export const eligible = (d) => d.approval === 'approved' && !(d.suspended_until && d.suspended_until > new Date());
export async function setOnline(id, loc) {
  return tx(async (c) => {
    const d = await c.one('select * from drivers where id=$1 for update', [id]);
    if (d.approval !== 'approved') throw conflict('NOT_APPROVED', 'حسابك لسه ما اتعمد من الإدارة', 'Your account is not approved yet'); if (!eligible(d)) throw conflict('SUSPENDED', 'حسابك موقوف مؤقتاً', 'Your account is temporarily suspended', { until: d.suspended_until });
    if (d.availability === 'busy') { await c.run('update drivers set go_offline_after=false where id=$1', [id]); return 'busy'; }
    await c.run("update drivers set availability='available', go_offline_after=false, last_lat=coalesce($2,last_lat), last_lng=coalesce($3,last_lng), last_loc_at=case when $2::float8 is null then last_loc_at else now() end where id=$1", [id, loc?.lat ?? null, loc?.lng ?? null]);
    await c.run('insert into driver_sessions(driver_id) values ($1) on conflict do nothing', [id]); await emit(c, 'admin', 'driver_status', { id, status: 'available', city_id: d.city_id, perm: 'ops.view' }); return 'available';
  });
}
export async function setOffline(c, id, reason = 'driver') {
  const d = await c.one('select * from drivers where id=$1 for update', [id]); if (d.availability === 'busy') { await c.run('update drivers set go_offline_after=true where id=$1', [id]); return 'busy'; }
  await c.run("update drivers set availability='offline', go_offline_after=false where id=$1", [id]); await c.run('update driver_sessions set ended_at=now(), end_reason=$2 where driver_id=$1 and ended_at is null', [id, reason]);
  const off = await c.q("update trip_assignments set status='expired', responded_at=now() where driver_id=$1 and status='pending' returning trip_id", [id]); for (const o of off) await c.run('update trips set next_dispatch_at=now() where id=$1', [o.trip_id]);
  await emit(c, ['admin', `driver:${id}`], 'driver_status', { id, status: 'offline', reason, city_id: d.city_id, perm: 'ops.view' }); return 'offline';
}
/** After a trip ends: back to available, or offline if the driver asked for it or is suspended. */
export async function freeDriver(c, id) { const d = await c.one("update drivers set availability='available' where id=$1 returning *", [id]); if (d.go_offline_after || !eligible(d)) await setOffline(c, id, d.go_offline_after ? 'driver' : 'suspended'); else await emit(c, ['admin', `driver:${id}`], 'driver_status', { id, status: 'available', city_id: d.city_id, perm: 'ops.view' }); }
export async function setApproval(c, id, to, note, by) {
  const d = await c.one('select * from drivers where id=$1 for update', [id]); if (d.approval === to && !note) return d;
  await c.run("update drivers set approval=$2, approval_note=$3, approved_at=case when $2='approved' then coalesce(approved_at,now()) else approved_at end, submitted_at=case when $2='under_review' then now() else submitted_at end, suspended_until=case when $2='approved' then null else suspended_until end where id=$1", [id, to, note]);
  await c.run('insert into driver_approval_events(driver_id,from_status,to_status,note,by_type,by_id) values ($1,$2,$3,$4,$5,$6)', [id, d.approval, to, note, by.type, by.id]);
  if (to !== 'approved' && d.availability !== 'offline') await setOffline(c, id, 'admin');
  const T = { approved: [['تم اعتماد حسابك 🎉', 'Your account is approved 🎉'], ['تقدر تتصل الآن وتستقبل المشاوير', 'You can go online and receive trips now']], rejected: [['لم يتم اعتماد طلبك', 'Your application was not approved'], [note || '', note || '']], info_required: [['مطلوب بيانات إضافية', 'More information needed'], [note || '', note || '']], suspended: [['تم إيقاف حسابك', 'Your account is suspended'], [note || '', note || '']] }[to];
  if (T) await notify(c, 'driver', id, 'approval', T[0], T[1]); await emit(c, 'admin', 'drivers', { id, city_id: d.city_id, perm: 'drivers.view' });
}
export const activePoints = async (c, id, s) => (await c.one("select coalesce(sum(points),0) p from driver_violations where driver_id=$1 and status='active' and created_at>now()-$2*interval '1 day' and created_at > coalesce((select max(created_at) from driver_approval_events where driver_id=$1 and note='auto-suspension'),'epoch')", [id, s.violations.expire_days])).p;
/** Violation points for a driver cancellation. Repeats inside the window cost more; reaching the limit suspends temporarily. No money is taken. */
export async function addViolation(c, driver, tripId, kind, note, stage) {
  const s = await getSettings(driver.city_id), V = s.violations; const rep = (await c.one("select count(*) n from driver_violations where driver_id=$1 and status='active' and created_at>now()-$2*interval '1 day'", [driver.id, V.repeat_window_days])).n;
  const points = (stage === 'after_arrival' ? V.after_arrival : V.before_arrival) + rep * V.repeat_extra; if (!points) return;
  await c.run('insert into driver_violations(driver_id,trip_id,kind,points,note) values ($1,$2,$3,$4,$5)', [driver.id, tripId, kind, points, note]); const total = await activePoints(c, driver.id, s);
  await notify(c, 'driver', driver.id, 'violation', ['تسجلت عليك مخالفة', 'A violation was recorded'], [`${points} نقطة — مجموعك ${total} من ${V.suspend_points}`, `${points} points — total ${total} of ${V.suspend_points}`]);
  if (total >= V.suspend_points) { const u = await c.one("update drivers set suspended_until=now()+$2*interval '1 hour' where id=$1 returning suspended_until", [driver.id, V.suspend_hours]); await c.run("insert into driver_approval_events(driver_id,from_status,to_status,note,by_type) values ($1,$2,'suspended','auto-suspension','system')", [driver.id, driver.approval]); await notify(c, 'driver', driver.id, 'suspended', ['إيقاف مؤقت', 'Temporary suspension'], [`حسابك موقوف ${V.suspend_hours} ساعة بسبب تكرار الإلغاء. تقدر تعترض من الدعم`, `Your account is suspended for ${V.suspend_hours} hours for repeated cancellations. You can appeal through support`], { until: u.suspended_until }); await audit(c, { type: 'system' }, 'driver.auto_suspend', 'driver', driver.id, { total }); }
}
/** Recompute one driver's day (Khartoum time) from trips and connection sessions. */
export async function summarize(c, driverId, day) {
  return c.one(`with b as (select ($2::date)::timestamp at time zone 'Africa/Khartoum' s, ($2::date+1)::timestamp at time zone 'Africa/Khartoum' e),
   se as (select greatest(started_at,b.s) s, least(coalesce(ended_at,now()),b.e,now()) e from driver_sessions, b where driver_id=$1 and started_at<b.e and coalesce(ended_at,now())>b.s),
   t as (select * from trips, b where driver_id=$1 and status='completed' and completed_at>=b.s and completed_at<b.e),
   x as (select count(*) n from cancellations c, b where c.by_type='driver' and c.by_id=$1 and c.created_at>=b.s and c.created_at<b.e)
   insert into driver_daily_summaries(driver_id,day,first_online,last_online,online_s,trip_s,wait_s,completed,cancelled,meters,revenue,commission,net,updated_at)
   select $1,$2::date,(select min(s) from se),(select max(e) from se),o.v,least(tr.v,o.v),greatest(o.v-tr.v,0),(select count(*) from t),(select n from x),(select coalesce(sum(distance_m),0) from t),(select coalesce(sum(base_fare),0) from t),(select coalesce(sum(driver_commission),0) from t),(select coalesce(sum(base_fare-driver_commission-case when discount_by='driver' then discount else 0 end),0) from t),now()
   from (select coalesce(extract(epoch from sum(e-s)),0)::int v from se) o, (select coalesce(extract(epoch from sum(completed_at-coalesce(assigned_at,started_at))),0)::int v from t) tr
   on conflict (driver_id,day) do update set first_online=excluded.first_online,last_online=excluded.last_online,online_s=excluded.online_s,trip_s=excluded.trip_s,wait_s=excluded.wait_s,completed=excluded.completed,cancelled=excluded.cancelled,meters=excluded.meters,revenue=excluded.revenue,commission=excluded.commission,net=excluded.net,updated_at=now() returning *`, [driverId, day]);
}
export const today = async () => (await one("select to_char(now() at time zone 'Africa/Khartoum','YYYY-MM-DD') d")).d;
export { q };
