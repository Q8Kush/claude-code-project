// Trip booking, dispatch and lifecycle. Every state change happens inside a transaction that locks the trip row first.
import { q, one, tx } from './db.js'; import { bad, conflict, notFound } from './errors.js'; import { quote, breakdown, routeOrFail, pointName, inPolygon, cityAt } from './pricing.js'; import { getSettings, approved } from './settings.js';
import { wallet, post, hold, closeHolds } from './ledger.js'; import { emit } from './events.js'; import { notify } from './notify.js'; import { freeDriver, addViolation, eligible, ACTIVE } from './drivers.js'; import { onTripCompleted } from './promos.js'; import { haversine, roadRoute } from './routing.js'; import { audit } from './auth.js';
const cust = (t) => `customer:${t.customer_id}`, drv = (t) => `driver:${t.driver_id}`;
const tell = (c, t, extra = []) => emit(c, ['admin', cust(t), ...(t.driver_id ? [drv(t)] : []), ...extra], 'trip', { id: t.id, status: t.status, city_id: t.city_id, perm: 'trips.view' });
const lockTrip = async (c, id) => { const t = await c.one('select * from trips where id=$1 for update', [id]); if (!t) throw notFound('المشوار غير موجود', 'Trip not found'); return t; };
async function move(c, t, to, event, by, { loc, set = '', params = [], details } = {}) {
  const n = await c.one(`update trips set status=$2${set ? ', ' + set : ''} where id=$1 returning *`, [t.id, to, ...params]);
  await c.run('insert into trip_events(trip_id,from_status,to_status,event,by_type,by_id,lat,lng,details) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [t.id, t.status, to, event, by.type, by.id || null, loc?.lat ?? null, loc?.lng ?? null, details || null]); return n;
}
/** What the driver's wallet must cover on a cash trip: both commissions, less any discount Jockey owes the driver. */
export const cashCover = (t) => Math.max(0, t.customer_commission + t.driver_commission - (t.discount_by === 'jockey' ? t.discount : 0));

export async function book(customer, b) {
  const again = await one('select id from trips where customer_id=$1 and idem_key=$2', [customer.id, b.idem_key]); if (again) return again.id;
  const pm = await one("select * from payment_methods where key=$1 and kind='trip' and enabled", [b.payment_method]); if (!pm) throw bad('PAYMENT_UNAVAILABLE', 'طريقة الدفع غير متاحة حالياً', 'Payment method is not available');
  if (pm.key === 'cash' && !(await approved('cash_commission'))) throw bad('CASH_DISABLED', 'الدفع كاش لسه ما اتفعّل', 'Cash payment is not enabled yet');
  try {
    return await tx(async (c) => {
      const Q = await quote({ customerId: customer.id, pickup: b.pickup, dest: b.dest, coupon: b.coupon }, c, true);
      if (b.expected_total !== Q.total) throw conflict('FARE_CHANGED', 'الأجرة اتحدثت. راجع السعر الجديد وأكّد', 'The fare was updated. Please review and confirm', { quote: publicQuote(Q) });
      if (await c.one("select 1 from cancellations x join trips t on t.id=x.trip_id where t.customer_id=$1 and x.fee_status='unpaid' limit 1", [customer.id])) throw conflict('UNPAID_FEE', 'عليك رسوم إلغاء ما مدفوعة. ادفعها من المحفظة عشان تطلب مشوار جديد', 'You have an unpaid cancellation fee. Pay it from your wallet to book again');
      const code = 'JK-' + (await c.one("select nextval('trip_code_seq') n")).n; const F = Q.fare;
      const t = await c.one(`insert into trips(code,city_id,customer_id,idem_key,pickup_lat,pickup_lng,pickup_name,dest_lat,dest_lng,dest_name,note,distance_m,duration_s,route,fare_snapshot,booking_fee,per_km,base_fare,customer_pct,driver_pct,customer_commission,driver_commission,coupon_id,coupon_snapshot,discount,discount_by,total,payment_method,cancel_fee_quote)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29) returning *`,
      [code, Q.city.id, customer.id, b.idem_key, b.pickup.lat, b.pickup.lng, await pointName(Q.city.slug, Q.city.id, b.pickup), b.dest.lat, b.dest.lng, await pointName(Q.city.slug, Q.city.id, b.dest), b.note, Q.distance_m, Q.route.duration_s, JSON.stringify(Q.route.path), F, F.booking_fee, F.per_km, Q.base_fare, Q.customer_pct, Q.driver_pct, Q.customer_commission, Q.driver_commission, Q.coupon?.id || null, Q.coupon, Q.discount, Q.discount_by, Q.total, pm.key, Q.cancel_fee]);
      if (Q.coupon) await c.run('insert into coupon_redemptions(coupon_id,customer_id,trip_id,amount) values ($1,$2,$3,$4)', [Q.coupon.id, customer.id, t.id, Q.discount]);
      if (pm.key === 'wallet') await hold(c, await wallet(c, 'customer', customer.id, true), t.total, 'trip_payment', 'trip', t.id);
      await c.run("insert into trip_events(trip_id,to_status,event,by_type,by_id,lat,lng) values ($1,'searching','requested','customer',$2,$3,$4)", [t.id, customer.id, b.pickup.lat, b.pickup.lng]);
      await tell(c, t); return t.id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint?.includes('idem_key')) return (await one('select id from trips where customer_id=$1 and idem_key=$2', [customer.id, b.idem_key])).id;
    if (e.code === '23505' && e.constraint === 'one_active_trip_customer') throw conflict('ACTIVE_TRIP', 'عندك مشوار شغال الآن', 'You already have an active trip'); throw e;
  }
}
export const publicQuote = (Q) => ({ city: { id: Q.city.id, name_ar: Q.city.name_ar, name_en: Q.city.name_en }, distance_m: Q.distance_m, duration_s: Q.route.duration_s, path: Q.route.path, booking_fee: Q.booking_fee, per_km: Q.per_km, min_fare: Q.min_fare, base_fare: Q.base_fare, customer_pct: Q.customer_pct, customer_commission: Q.customer_commission, discount: Q.discount, total: Q.total, cancel_fee: Q.cancel_fee, coupon: Q.coupon ? { code: Q.coupon.code, title_ar: Q.coupon.title_ar, title_en: Q.coupon.title_en } : null });

// ───────── dispatch ─────────
/** Move one searching trip forward: close old offers, then offer it to the next nearest group. Safe to call at any time from any server. */
export async function dispatch(tripId) {
  const t0 = await one('select * from trips where id=$1', [tripId]); if (!t0 || !['searching', 'offered'].includes(t0.status)) return;
  const s = await getSettings(t0.city_id), D = s.dispatch, city = await one('select slug, status from cities where id=$1', [t0.city_id]); const need = t0.payment_method === 'cash' ? cashCover(t0) : 0;
  const cand = await q(`select d.id, d.last_lat lat, d.last_lng lng, geo_dist(d.last_lat,d.last_lng,$2,$3) m from drivers d left join wallets w on w.owner_type='driver' and w.owner_id=d.id
    where d.city_id=$1 and d.approval='approved' and d.availability='available' and (d.suspended_until is null or d.suspended_until<now()) and d.last_loc_at>now()-$4*interval '1 second' and not d.go_offline_after
      and coalesce(w.balance-w.reserved,0)>=$5 and d.phone <> (select phone from customers where id=$8)
      and geo_dist(d.last_lat,d.last_lng,$2,$3)<=$6*1000 and not exists (select 1 from trip_assignments a where a.driver_id=d.id and ((a.trip_id=$7 and a.status<>'cancelled') or (a.status='pending' and a.expires_at>now())))
    order by m limit $9`, [t0.city_id, t0.pickup_lat, t0.pickup_lng, D.location_stale_s, need, D.radius_km, tripId, t0.customer_id, D.group_size * 2]);
  // rank by real road time to the pickup, not by straight-line distance
  for (const d of cand) { try { const r = await roadRoute(city.slug, [[d.lat, d.lng], [t0.pickup_lat, t0.pickup_lng]]); d.eta = r.duration_s; d.road = r.distance_m; } catch { d.eta = Infinity; } }
  const ranked = cand.filter((d) => d.eta < Infinity).sort((a, b) => a.eta - b.eta);
  return tx(async (c) => {
    const t = await lockTrip(c, tripId); if (!['searching', 'offered'].includes(t.status)) return;
    const lapsed = await c.q("update trip_assignments set status='expired', responded_at=now() where trip_id=$1 and status='pending' and expires_at<=clock_timestamp() returning driver_id", [t.id]); if (lapsed.length) await emit(c, lapsed.map((r) => `driver:${r.driver_id}`), 'offer_closed', { trip_id: t.id, reason: 'expired' });
    const live = await c.one("select min(expires_at) e from trip_assignments where trip_id=$1 and status='pending'", [t.id]); if (live.e) { await c.run('update trips set next_dispatch_at=$2 where id=$1', [t.id, live.e]); return; }
    const age = (Date.now() - t.search_started_at) / 1000; const giveUp = city.status !== 'active' || t.round >= D.max_rounds || age > D.search_timeout_s;
    const picked = []; if (!giveUp) for (const d of ranked) { if (picked.length >= D.group_size) break; const ok = await c.one("select id from drivers where id=$1 and availability='available' and not exists (select 1 from trip_assignments a where a.driver_id=$1 and a.status='pending' and a.expires_at>now()) for update skip locked", [d.id]); if (ok) picked.push(d); }
    if (picked.length) {
      const round = t.round + 1; const e = await c.one("select clock_timestamp()+$1*interval '1 second' e", [D.offer_seconds]);
      for (const d of picked) { await c.run('insert into trip_assignments(trip_id,driver_id,round,distance_m,eta_s,expires_at) values ($1,$2,$3,$4,$5,$6) on conflict (trip_id,driver_id) do update set round=$3, distance_m=$4, eta_s=$5, expires_at=$6, status=$7, offered_at=now(), responded_at=null', [t.id, d.id, round, d.road, d.eta, e.e, 'pending']); await notify(c, 'driver', d.id, 'offer', ['مشوار جديد 🛺', 'New trip 🛺'], [`${t.pickup_name} ← ${t.dest_name} · ${t.base_fare} ج.س`, `${t.pickup_name} → ${t.dest_name} · ${t.base_fare} SDG`], { trip_id: t.id }); }
      const p = { set: 'round=$3, next_dispatch_at=$4, no_driver_since=null', params: [round, e.e], details: { round, drivers: picked.map((d) => d.id) } };
      const n = t.status === 'searching' ? await move(c, t, 'offered', 'offered', { type: 'system' }, p) : await move(c, t, 'offered', 'next_group', { type: 'system' }, p); await tell(c, n, picked.map((d) => `driver:${d.id}`)); return;
    }
    const since = t.no_driver_since || new Date(); const waited = (Date.now() - since) / 1000;
    if (giveUp || waited >= D.no_driver_wait_s) {
      const n = await move(c, t, 'expired', 'no_driver', { type: 'system' }, { set: 'next_dispatch_at=null', details: { rounds: t.round } }); await closeHolds(c, 'trip', t.id, 'released'); await c.run("update coupon_redemptions set status='released' where trip_id=$1", [t.id]);
      await notify(c, 'customer', t.customer_id, 'expired', ['ما لقينا جوكي متاح', 'No jockey available'], ['كل السائقين القريبين مشغولين الآن. جرّب تاني بعد شوية — ما اتخصم منك شي', 'All nearby drivers are busy. Please try again shortly — you were not charged'], { trip_id: t.id }); await tell(c, n); return;
    }
    if (t.status === 'offered') { const n = await move(c, t, 'searching', 'no_response', { type: 'system' }, { set: "no_driver_since=$3, next_dispatch_at=now()+interval '4 seconds'", params: [since] }); await tell(c, n); } else { await c.run("update trips set no_driver_since=$2, next_dispatch_at=now()+interval '4 seconds' where id=$1", [t.id, since]); if (!t.no_driver_since) await emit(c, cust(t), 'no_drivers_yet', { trip_id: t.id }); }
  });
}
export async function dispatchDue() { const due = await q("select id from trips where status in ('searching','offered') and next_dispatch_at<=now() order by next_dispatch_at limit 50"); for (const t of due) await dispatch(t.id).catch((e) => { console.error(JSON.stringify({ level: 'error', msg: 'dispatch', trip: t.id, error: e.message })); }); return due.length; }

/** Atomic acceptance. The trip row lock serialises competing drivers; two unique indexes back it up. A repeated request from the winner succeeds again. */
export async function accept(driver, tripId, loc) {
  const r = await tx(async (c) => {
    const t = await lockTrip(c, tripId); const a = await c.one('select *, expires_at>clock_timestamp() live from trip_assignments where trip_id=$1 and driver_id=$2', [tripId, driver.id]); if (!a) throw notFound('العرض غير موجود', 'Offer not found');
    if (t.driver_id === driver.id && a.status === 'accepted') return t.id;
    if (t.driver_id && t.driver_id !== driver.id) throw conflict('TAKEN', 'سبقك جوكي تاني للمشوار ده', 'Another driver already took this trip');
    if (t.status !== 'offered' || a.status !== 'pending') throw conflict('OFFER_CLOSED', 'العرض ده اتقفل', 'This offer is closed'); if (!a.live) throw conflict('OFFER_EXPIRED', 'انتهت مهلة القبول', 'The offer has expired');
    const d = await c.one('select * from drivers where id=$1 for update', [driver.id]); if (!eligible(d) || d.availability !== 'available') throw conflict('NOT_AVAILABLE', 'حالتك ما بتسمح بقبول مشوار الآن', 'You cannot accept trips right now');
    if (t.payment_method === 'cash') { if (!(await approved('cash_commission'))) throw conflict('CASH_DISABLED', 'مشاوير الكاش غير مفعّلة', 'Cash trips are not enabled'); try { await hold(c, await wallet(c, 'driver', d.id, true), cashCover(t), 'commission', 'trip', t.id); } catch (e) { if (e.code === 'INSUFFICIENT_FUNDS') throw conflict('LOW_WALLET', 'رصيد محفظتك ما بيغطي عمولة المشوار. اشحن المحفظة', 'Your wallet does not cover this trip’s commission. Please top up'); throw e; } }
    await c.run("update trip_assignments set status='accepted', responded_at=now() where id=$1", [a.id]); const others = await c.q("update trip_assignments set status='cancelled', responded_at=now() where status='pending' and ((trip_id=$1 and driver_id<>$2) or (driver_id=$2 and trip_id<>$1)) returning trip_id, driver_id", [tripId, driver.id]);
    for (const o of others) if (o.trip_id !== tripId) await c.run('update trips set next_dispatch_at=now() where id=$1', [o.trip_id]);
    await c.run("update drivers set availability='busy' where id=$1", [d.id]); const n = await move(c, t, 'assigned', 'accepted', { type: 'driver', id: d.id }, { loc: loc || { lat: d.last_lat, lng: d.last_lng }, set: 'driver_id=$3, assigned_at=now(), next_dispatch_at=null, eta_s=$4', params: [d.id, a.eta_s] });
    await emit(c, others.filter((o) => o.trip_id === tripId).map((o) => `driver:${o.driver_id}`), 'offer_closed', { trip_id: tripId, reason: 'taken' }); await tell(c, n);
    await emit(c, 'admin', 'driver_status', { id: d.id, status: 'busy', city_id: d.city_id, perm: 'ops.view' });
    await notify(c, 'customer', t.customer_id, 'accepted', ['جوكي في الطريق ليك 🛺', 'Your jockey is on the way 🛺'], [`${d.name} قبل مشوارك — يصل خلال ${Math.max(1, Math.round(a.eta_s / 60))} دقيقة تقريباً`, `${d.name} accepted — arriving in about ${Math.max(1, Math.round(a.eta_s / 60))} min`], { trip_id: t.id }); return t.id;
  }); return r;
}
export async function reject(driver, tripId) {
  await tx(async (c) => { const t = await lockTrip(c, tripId); const a = await c.one("update trip_assignments set status='rejected', responded_at=now() where trip_id=$1 and driver_id=$2 and status='pending' returning id", [tripId, driver.id]); if (!a) return; if (!(await c.one("select 1 from trip_assignments where trip_id=$1 and status='pending'", [tripId])) && t.status === 'offered') await c.run('update trips set next_dispatch_at=now() where id=$1', [tripId]); });
  await dispatchDue();
}
const mine = (t, driver) => { if (t.driver_id !== driver.id) throw notFound('المشوار غير موجود', 'Trip not found'); };
export async function arrived(driver, id, loc) {
  return tx(async (c) => { const t = await lockTrip(c, id); mine(t, driver); if (t.status === 'driver_arrived') return; if (!['assigned', 'driver_arriving'].includes(t.status)) throw conflict('BAD_STATE', 'المشوار ما في حالة تسمح بده', 'The trip is not in a state that allows this');
    const far = loc ? Math.round(haversine([loc.lat, loc.lng], [t.pickup_lat, t.pickup_lng])) : null; const n = await move(c, t, 'driver_arrived', 'arrived', { type: 'driver', id: driver.id }, { loc, set: 'arrived_at=now()', details: { metres_from_pickup: far } }); await tell(c, n);
    await notify(c, 'customer', t.customer_id, 'arrived', ['الجوكي وصل 📍', 'Your jockey has arrived 📍'], ['الركشة في انتظارك عند نقطة الانطلاق', 'The rickshaw is waiting at your pickup point'], { trip_id: id }); });
}
export async function start(driver, id, loc) {
  return tx(async (c) => { const t = await lockTrip(c, id); mine(t, driver); if (t.status === 'in_progress') return; if (t.status !== 'driver_arrived') throw conflict('BAD_STATE', 'اضغط «وصلت» أول قبل بداية المشوار', 'Press Arrived before starting the trip');
    const n = await move(c, t, 'in_progress', 'started', { type: 'driver', id: driver.id }, { loc, set: 'started_at=now()' }); await tell(c, n); await notify(c, 'customer', t.customer_id, 'started', ['المشوار بدأ', 'Trip started'], [`متجهين إلى ${t.dest_name}`, `Heading to ${t.dest_name}`], { trip_id: id }); });
}
export function tripLines(t, D, C) {
  const T = t.total, L = []; L.push(t.payment_method === 'cash' ? { account: 'DRIVER_CASH', dr: T, memo: 'كاش استلمه السائق' } : { wallet: C, dr: T, memo: 'دفع المشوار من المحفظة' });
  L.push({ wallet: D, cr: t.base_fare, memo: 'أجرة المشوار' }, { account: 'REV_CUSTOMER_COMMISSION', cr: t.customer_commission }, { wallet: D, dr: t.driver_commission, memo: 'عمولة السائق' }, { account: 'REV_DRIVER_COMMISSION', cr: t.driver_commission });
  if (t.discount) L.push(t.discount_by === 'driver' ? { wallet: D, dr: t.discount, memo: 'خصم كوبون على السائق' } : { account: 'EXP_DISCOUNTS', dr: t.discount, memo: 'خصم كوبون على جوكي' });
  if (t.payment_method === 'cash') L.push({ wallet: D, dr: T, memo: 'كاش استلمه السائق من العميل' }, { account: 'DRIVER_CASH', cr: T }); return L;
}
export async function complete(driver, id, loc) {
  return tx(async (c) => {
    const t = await lockTrip(c, id); mine(t, driver); if (t.status === 'completed') return; if (t.status !== 'in_progress') throw conflict('BAD_STATE', 'المشوار لسه ما بدأ', 'The trip has not started');
    await c.run("update trip_destination_changes set status='expired' where trip_id=$1 and status='pending'", [id]);
    const far = loc ? Math.round(haversine([loc.lat, loc.lng], [t.dest_lat, t.dest_lng])) : null; const n = await move(c, t, 'completed', 'completed', { type: 'driver', id: driver.id }, { loc, set: 'completed_at=now()', details: { metres_from_destination: far } });
    const D = await wallet(c, 'driver', driver.id, true), C = t.payment_method === 'wallet' ? await wallet(c, 'customer', t.customer_id, true) : null; await closeHolds(c, 'trip', id, 'captured');
    await post(c, { type: 'trip', idem: `trip:${id}`, refType: 'trip', refId: id, cityId: t.city_id, memo: `مشوار ${t.code}`, by: { type: 'driver', id: driver.id }, lines: tripLines(t, D, C) });
    await c.run("update coupon_redemptions set status='used' where trip_id=$1", [id]); await freeDriver(c, driver.id); await tell(c, n);
    await notify(c, 'customer', t.customer_id, 'completed', ['حمد لله على السلامة 🌟', 'You have arrived 🌟'], [`المبلغ ${t.total} ج.س — قيّم الجوكي`, `Total ${t.total} SDG — rate your jockey`], { trip_id: id }); await onTripCompleted(c, n);
  });
}

// ───────── cancellation ─────────
export const cancelFee = (t) => (t.status === 'driver_arrived' ? t.cancel_fee_quote : 0);
const refundTrip = async (c, t) => { await closeHolds(c, 'trip', t.id, 'released'); await c.run("update coupon_redemptions set status='released' where trip_id=$1", [t.id]); await c.run("update trip_destination_changes set status='expired' where trip_id=$1 and status='pending'", [t.id]); };
export async function customerCancel(customer, id, reason, acceptFee) {
  return tx(async (c) => {
    const t = await lockTrip(c, id); if (t.customer_id !== customer.id) throw notFound('المشوار غير موجود', 'Trip not found'); if (t.status === 'cancelled') return { fee: t.cancel_fee };
    if (t.status === 'in_progress') throw conflict('IN_PROGRESS', 'المشوار شغال. لو في مشكلة تواصل مع الدعم', 'The trip is in progress. Contact support if there is a problem'); if (!['searching', 'offered', 'assigned', 'driver_arriving', 'driver_arrived'].includes(t.status)) throw conflict('BAD_STATE', 'المشوار انتهى', 'The trip has ended');
    const fee = cancelFee(t); if (fee && acceptFee !== fee) throw conflict('FEE_REQUIRED', `الإلغاء بعد وصول الجوكي عليه رسوم ${fee} ج.س`, `Cancelling after arrival costs ${fee} SDG`, { fee });
    await c.run("update trip_assignments set status='cancelled', responded_at=now() where trip_id=$1 and status='pending'", [id]); const offered = await c.q("select driver_id from trip_assignments where trip_id=$1 and status='cancelled'", [id]);
    await refundTrip(c, t); let st = 'none';
    const n = await move(c, t, 'cancelled', 'cancelled', { type: 'customer', id: customer.id }, { set: "cancelled_at=now(), cancelled_by='customer', cancel_reason=$3, cancel_fee=$4, next_dispatch_at=null", params: [reason, fee], details: { reason, fee } });
    const x = await c.one("insert into cancellations(trip_id,by_type,by_id,stage,reason,fee) values ($1,'customer',$2,$3,$4,$5) returning *", [id, customer.id, t.status, reason, fee]);
    if (fee) { const w = await wallet(c, 'customer', customer.id, true); if (w.balance - w.reserved >= fee) { await chargeFee(c, x, n); st = 'paid'; } else { await c.run("update cancellations set fee_status='unpaid' where id=$1", [x.id]); st = 'unpaid'; } }
    if (t.driver_id) { await freeDriver(c, t.driver_id); await notify(c, 'driver', t.driver_id, 'cancelled', ['العميل ألغى المشوار', 'The customer cancelled'], [reason, reason], { trip_id: id }); } await tell(c, n, offered.map((o) => `driver:${o.driver_id}`)); return { fee, fee_status: st };
  });
}
export async function chargeFee(c, x, t) {
  const s = await getSettings(t.city_id); const share = t.driver_id ? Math.floor((x.fee * s.cancellation.driver_share_pct) / 100) : 0; const C = await wallet(c, 'customer', t.customer_id, true);
  await post(c, { type: 'cancel_fee', idem: `cancel_fee:${x.id}`, refType: 'trip', refId: t.id, cityId: t.city_id, memo: `رسوم إلغاء ${t.code}`, lines: [{ wallet: C, dr: x.fee }, { account: 'REV_CANCEL_FEES', cr: x.fee - share }, ...(share ? [{ wallet: await wallet(c, 'driver', t.driver_id, true), cr: share }] : [])] }); await c.run("update cancellations set fee_status='paid' where id=$1", [x.id]);
}
export async function payFees(customer) { return tx(async (c) => { const xs = await c.q("select x.*, t.city_id, t.driver_id, t.code from cancellations x join trips t on t.id=x.trip_id where t.customer_id=$1 and x.fee_status='unpaid' order by x.id for update of x", [customer.id]); for (const x of xs) await chargeFee(c, x, { id: x.trip_id, city_id: x.city_id, driver_id: x.driver_id, customer_id: customer.id, code: x.code }); return xs.reduce((a, x) => a + x.fee, 0); }); }
export async function driverCancel(driver, id, reason, loc) {
  await tx(async (c) => {
    const t = await lockTrip(c, id); mine(t, driver); if (!['assigned', 'driver_arriving', 'driver_arrived'].includes(t.status)) throw conflict('BAD_STATE', 'ما ممكن تلغي المشوار في الحالة دي', 'You cannot cancel at this stage');
    const stage = t.status === 'driver_arrived' ? 'after_arrival' : 'before_arrival'; await closeHolds(c, 'trip', id, 'released', 'commission'); await c.run("update trip_destination_changes set status='expired' where trip_id=$1 and status='pending'", [id]);
    await c.run("update trip_assignments set status='released' where trip_id=$1 and driver_id=$2", [id, driver.id]); await c.run("insert into cancellations(trip_id,by_type,by_id,stage,reason) values ($1,'driver',$2,$3,$4)", [id, driver.id, stage, reason]);
    const n = await move(c, t, 'searching', 'driver_cancelled', { type: 'driver', id: driver.id }, { loc, set: 'driver_id=null, assigned_at=null, arrived_at=null, eta_s=null, round=0, search_started_at=now(), no_driver_since=null, next_dispatch_at=now()', details: { reason, stage } });
    await addViolation(c, await c.one('select * from drivers where id=$1', [driver.id]), id, 'cancellation', reason, stage); await freeDriver(c, driver.id); await tell(c, n, [`driver:${driver.id}`]);
    await notify(c, 'customer', t.customer_id, 'driver_cancelled', ['الجوكي اعتذر عن المشوار', 'Your jockey cancelled'], ['بنفتش ليك جوكي تاني حالاً — ما عليك أي رسوم', 'We are finding you another jockey now — no charge'], { trip_id: id });
  }); await dispatchDue();
}
export async function adminCancel(admin, id, reason, ip) {
  return tx(async (c) => {
    const t = await lockTrip(c, id); if (['completed', 'cancelled', 'expired'].includes(t.status)) throw conflict('BAD_STATE', 'المشوار انتهى', 'The trip has ended'); await c.run("update trip_assignments set status='cancelled', responded_at=now() where trip_id=$1 and status='pending'", [id]); await refundTrip(c, t);
    const n = await move(c, t, 'cancelled', 'cancelled', { type: 'admin', id: admin.id }, { set: "cancelled_at=now(), cancelled_by='admin', cancel_reason=$3, next_dispatch_at=null", params: [reason], details: { reason } }); await c.run("insert into cancellations(trip_id,by_type,by_id,stage,reason) values ($1,'admin',$2,$3,$4)", [id, admin.id, t.status, reason]); await audit(c, { type: 'admin', id: admin.id, ip }, 'trip.cancel', 'trip', id, { reason });
    if (t.driver_id) { await freeDriver(c, t.driver_id); await notify(c, 'driver', t.driver_id, 'cancelled', ['الإدارة ألغت المشوار', 'The trip was cancelled by support'], [reason, reason], { trip_id: id }); } await notify(c, 'customer', t.customer_id, 'cancelled', ['الإدارة ألغت المشوار', 'Your trip was cancelled by support'], [reason, reason], { trip_id: id }); await tell(c, n);
  });
}

// ───────── destination change ─────────
export async function changeQuote(t, dest) {
  if (!['assigned', 'driver_arriving', 'driver_arrived', 'in_progress'].includes(t.status)) throw conflict('BAD_STATE', 'تغيير الوجهة متاح بعد قبول الجوكي', 'You can change the destination after a driver accepts'); const city = await one('select * from cities where id=$1', [t.city_id]);
  if ((await cityAt(dest))?.id !== city.id) throw bad('OUT_OF_SERVICE', 'الوجهة الجديدة خارج المدينة', 'The new destination is outside the city'); const zs = await q("select * from operating_zones where city_id=$1 and status='disabled'", [city.id]); if (zs.some((z) => inPolygon([dest.lng, dest.lat], z.polygon))) throw bad('ZONE_DISABLED', 'المنطقة موقوفة مؤقتاً', 'That zone is temporarily unavailable');
  const pts = [[t.pickup_lat, t.pickup_lng]]; if (t.status === 'in_progress') { const d = await one('select last_lat, last_lng from drivers where id=$1', [t.driver_id]); if (d.last_lat && haversine(pts[0], [d.last_lat, d.last_lng]) > 60) pts.push([d.last_lat, d.last_lng]); } pts.push([dest.lat, dest.lng]);
  const r = await routeOrFail(city.slug, pts); const b = breakdown(t.fare_snapshot, t, r.distance_m, t.coupon_snapshot); return { ...b, duration_s: r.duration_s, path: r.path, dest: { ...dest, name: await pointName(city.slug, city.id, dest) } };
}
export async function requestChange(customer, id, dest, expected) {
  const t0 = await one('select * from trips where id=$1 and customer_id=$2', [id, customer.id]); if (!t0) throw notFound(); const Q = await changeQuote(t0, dest); if (expected !== Q.total) throw conflict('FARE_CHANGED', 'الأجرة اتحدثت. راجع السعر الجديد', 'The fare was updated. Please review it', { quote: Q });
  return tx(async (c) => {
    const t = await lockTrip(c, id); if (!['assigned', 'driver_arriving', 'driver_arrived', 'in_progress'].includes(t.status)) throw conflict('BAD_STATE', 'المشوار انتهى', 'The trip has ended'); await c.run("update trip_destination_changes set status='expired' where trip_id=$1 and status='pending' and expires_at<=now()", [id]);
    if (await c.one("select 1 from trip_destination_changes where trip_id=$1 and status='pending'", [id])) throw conflict('CHANGE_PENDING', 'في طلب تغيير منتظر رد الجوكي', 'A change request is already waiting for the driver'); if (t.payment_method === 'wallet') { const w = await wallet(c, 'customer', customer.id); if (w.balance - w.reserved + t.total < Q.total) throw conflict('INSUFFICIENT_FUNDS', 'رصيد المحفظة ما بيكفي للوجهة الجديدة', 'Your wallet does not cover the new destination'); }
    const s = await getSettings(t.city_id); const x = await c.one("insert into trip_destination_changes(trip_id,old_lat,old_lng,old_name,new_lat,new_lng,new_name,old_total,new_total,quote,expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+$11*interval '1 second') returning id", [id, t.dest_lat, t.dest_lng, t.dest_name, Q.dest.lat, Q.dest.lng, Q.dest.name, t.total, Q.total, JSON.stringify(Q), s.destination_change.seconds]);
    await notify(c, 'driver', t.driver_id, 'dest_change', ['العميل عاوز يغير الوجهة', 'Destination change request'], [`${Q.dest.name} — الأجرة الجديدة ${Q.base_fare} ج.س`, `${Q.dest.name} — new fare ${Q.base_fare} SDG`], { trip_id: id }); await tell(c, t); return x.id;
  });
}
export async function answerChange(driver, id, yes) {
  return tx(async (c) => {
    const t = await lockTrip(c, id); mine(t, driver); const x = await c.one("select *, expires_at>now() live from trip_destination_changes where trip_id=$1 and status='pending' for update", [id]); if (!x || !x.live) throw conflict('CHANGE_EXPIRED', 'طلب التغيير انتهى', 'The change request has expired');
    await c.run('update trip_destination_changes set status=$2, driver_responded_at=now() where id=$1', [x.id, yes ? 'approved' : 'rejected']); const Q = x.quote;
    if (yes) {
      const nt = await c.one('update trips set dest_lat=$2,dest_lng=$3,dest_name=$4,distance_m=$5,duration_s=$6,route=$7,base_fare=$8,customer_commission=$9,driver_commission=$10,discount=$11,discount_by=$12,total=$13 where id=$1 returning *', [id, x.new_lat, x.new_lng, x.new_name, Q.distance_m, Q.duration_s, JSON.stringify(Q.path), Q.base_fare, Q.customer_commission, Q.driver_commission, Q.discount, Q.discount_by, Q.total]);
      await closeHolds(c, 'trip', id, 'released'); if (t.payment_method === 'wallet') await hold(c, await wallet(c, 'customer', t.customer_id, true), nt.total, 'trip_payment', 'trip', id); else { try { await hold(c, await wallet(c, 'driver', driver.id, true), cashCover(nt), 'commission', 'trip', id); } catch (e) { if (e.code === 'INSUFFICIENT_FUNDS') throw conflict('LOW_WALLET', 'رصيد محفظتك ما بيغطي عمولة الأجرة الجديدة', 'Your wallet does not cover the new commission'); throw e; } }
      await c.run('update coupon_redemptions set amount=$2 where trip_id=$1', [id, nt.discount]);
    }
    await c.run('insert into trip_events(trip_id,from_status,to_status,event,by_type,by_id,details) values ($1,$2,$2,$3,$4,$5,$6)', [id, t.status, yes ? 'destination_changed' : 'destination_change_rejected', 'driver', driver.id, { old: x.old_name, new: x.new_name, old_total: x.old_total, new_total: x.new_total }]);
    await notify(c, 'customer', t.customer_id, 'dest_change', yes ? ['الجوكي وافق على الوجهة الجديدة', 'New destination approved'] : ['الجوكي ما قدر يغير الوجهة', 'Destination change declined'], yes ? [`الأجرة الآن ${x.new_total} ج.س`, `Your fare is now ${x.new_total} SDG`] : ['المشوار مستمر للوجهة الأصلية', 'The trip continues to the original destination'], { trip_id: id }); await tell(c, t);
  });
}

// ───────── live location ─────────
const etaCache = new Map();
export async function location(driver, points) {
  const pts = points.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), h: Number(p.heading) || null, acc: Number(p.accuracy) || 0, at: p.at && Math.abs(Date.now() - p.at) < 6e5 ? new Date(Math.min(p.at, Date.now())) : new Date() })).filter((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && (p.lat || p.lng) && p.acc < 1500).slice(-60); if (!pts.length) return;
  const l = pts[pts.length - 1]; const d = await one("update drivers set last_lat=$2,last_lng=$3,last_heading=$4,last_loc_at=greatest(coalesce(last_loc_at,'epoch'),$5) where id=$1 and availability<>'offline' returning id, city_id, availability", [driver.id, l.lat, l.lng, l.h, l.at]); if (!d) return;
  const t = d.availability === 'busy' ? await one(`select * from trips where driver_id=$1 and status in ${ACTIVE}`, [d.id]) : null; const db = { q };
  await emit(db, 'admin', 'driver_loc', { id: d.id, city_id: d.city_id, lat: l.lat, lng: l.lng, status: d.availability, trip_id: t?.id });
  if (!t) return; await q('insert into trip_locations(trip_id,driver_id,lat,lng,at) select $1,$2,* from unnest($3::float8[],$4::float8[],$5::timestamptz[])', [t.id, d.id, pts.map((p) => p.lat), pts.map((p) => p.lng), pts.map((p) => p.at)]);
  if (t.status === 'assigned') await tx(async (c) => { const x = await lockTrip(c, t.id); if (x.status === 'assigned') { const n = await move(c, x, 'driver_arriving', 'heading_to_pickup', { type: 'system' }, { loc: l }); await tell(c, n); } });
  let e = etaCache.get(t.id); const phase = t.status === 'in_progress' ? 'd' : 'p'; if (t.status !== 'driver_arrived' && (!e || e.phase !== phase || Date.now() - e.at > 8000)) { const to = phase === 'd' ? [t.dest_lat, t.dest_lng] : [t.pickup_lat, t.pickup_lng]; const slug = (await one('select slug from cities where id=$1', [t.city_id])).slug; const r = await roadRoute(slug, [[l.lat, l.lng], to]).catch(() => null); e = { at: Date.now(), phase, eta_s: r?.duration_s ?? null, left_m: r?.distance_m ?? null }; etaCache.set(t.id, e); if (etaCache.size > 5000) etaCache.delete(etaCache.keys().next().value); }
  await emit(db, cust(t), 'driver_loc', { trip_id: t.id, lat: l.lat, lng: l.lng, heading: l.h, at: l.at, eta_s: t.status === 'driver_arrived' ? 0 : e?.eta_s, left_m: t.status === 'driver_arrived' ? 0 : e?.left_m });
}
