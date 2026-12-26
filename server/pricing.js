import { q, one } from './db.js'; import { bad, conflict } from './errors.js'; import { getSettings, approved } from './settings.js'; import { roadRoute, RoutingError, roadName } from './routing.js';
export function inPolygon([x, y], poly) { let r = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r; } return r; }
export async function cityAt(p) { const cs = await q('select * from cities order by id'); return cs.find((c) => inPolygon([p.lng, p.lat], c.boundary)) || null; }
/** City that serves both points, or a clear refusal. */
export async function serviceCity(points) {
  const city = await cityAt(points[0]); if (!city || city.status === 'inactive') throw bad('OUT_OF_SERVICE', 'الموقع خارج مناطق خدمة زول جوكي حالياً', 'This location is outside our service area');
  if (city.status === 'paused') throw bad('CITY_PAUSED', `الخدمة موقوفة مؤقتاً في ${city.name_ar}${city.pause_reason ? ': ' + city.pause_reason : ''}`, `Service is paused in ${city.name_en}`);
  if (points.some((p) => !inPolygon([p.lng, p.lat], city.boundary))) throw bad('OUT_OF_SERVICE', 'الوجهة خارج حدود المدينة المخدومة', 'The destination is outside the city service area');
  const zones = await q("select * from operating_zones where city_id=$1 and status='disabled'", [city.id]);
  for (const p of points) { const z = zones.find((z) => inPolygon([p.lng, p.lat], z.polygon)); if (z) throw bad('ZONE_DISABLED', `منطقة ${z.name_ar} موقوفة مؤقتاً${z.reason ? ': ' + z.reason : ''}`, `The ${z.name_en || z.name_ar} zone is temporarily unavailable`); }
  return city;
}
export async function routeOrFail(slug, pts) {
  try { return await roadRoute(slug, pts); } catch (e) {
    if (!(e instanceof RoutingError)) throw new (bad('x').constructor)(503, 'ROUTING_DOWN', 'خدمة المسارات غير متاحة حالياً، جرّب بعد شوية', 'Routing is temporarily unavailable');
    if (e.message === 'TOO_FAR_FROM_ROAD') throw bad('TOO_FAR_FROM_ROAD', 'النقطة بعيدة من أقرب شارع. حرّك الدبوس لأقرب طريق', 'That point is too far from a road. Move the pin closer to a street');
    throw bad(e.message, 'ما قدرنا نلقى طريق بين النقطتين', 'No road route was found between these points');
  }
}
export const activeFare = (cityId, c = { one }) => c.one('select * from fare_settings where city_id=$1 and effective_from<=now() order by effective_from desc, id desc limit 1', [cityId]).then((f) => (f?.active ? f : null));
export function fareFor(f, meters) {
  let base = Math.max(Math.round(f.booking_fee + (meters / 1000) * f.per_km), f.min_fare); const s = f.round_step || 1; const op = { up: Math.ceil, down: Math.floor, nearest: Math.round }[f.round_mode] || Math.round;
  base = op(base / s) * s; return Math.max(base, 0);
}
export function discountFor(cp, base) { if (!cp) return 0; const d = cp.kind === 'percent' ? Math.floor((base * cp.value) / 100) : cp.value; return Math.min(d, cp.max_discount ?? Infinity, base); }
export function breakdown(f, pct, meters, coupon) {
  const base_fare = fareFor(f, meters); const customer_commission = Math.round((base_fare * pct.customer_pct) / 100), driver_commission = Math.round((base_fare * pct.driver_pct) / 100); const discount = coupon && base_fare >= (coupon.min_trip || 0) ? discountFor(coupon, base_fare) : 0;
  return { distance_m: meters, booking_fee: f.booking_fee, per_km: f.per_km, min_fare: f.min_fare, base_fare, customer_pct: pct.customer_pct, driver_pct: pct.driver_pct, customer_commission, driver_commission, discount, discount_by: discount ? coupon.funded_by : null, total: base_fare + customer_commission - discount, driver_net: base_fare - driver_commission - (discount && coupon.funded_by === 'driver' ? discount : 0) };
}
/** Validate a coupon for this customer and trip. With lock=true the row is locked so limits cannot be exceeded by parallel bookings. */
export async function couponFor(c, code, { customerId, cityId, base }, lock = false) {
  const no = (code2, ar, en) => { throw bad(code2, ar, en); };
  const cp = await c.one(`select * from coupons where code=upper($1)${lock ? ' for update' : ''}`, [String(code).trim()]); if (!cp || !cp.active) no('COUPON_INVALID', 'كود الخصم غير صحيح أو موقوف', 'Invalid or inactive coupon');
  const now = new Date(); if (cp.starts_at > now) no('COUPON_NOT_STARTED', 'الكوبون لسه ما بدأ', 'Coupon has not started yet'); if (cp.ends_at && cp.ends_at < now) no('COUPON_EXPIRED', 'الكوبون انتهت صلاحيته', 'Coupon has expired');
  if (cp.city_ids && !cp.city_ids.includes(cityId)) no('COUPON_CITY', 'الكوبون ما متاح في مدينتك', 'Coupon is not available in your city'); if (base < cp.min_trip) no('COUPON_MIN', `الكوبون للمشاوير من ${cp.min_trip} ج.س وفوق`, `Coupon requires a trip of at least ${cp.min_trip} SDG`);
  if (cp.funded_by === 'driver' && !(await approved('driver_coupons'))) no('COUPON_INVALID', 'الكوبون غير مفعّل', 'Coupon is not enabled');
  const u = await c.one("select count(*) n, count(*) filter (where customer_id=$2) mine from coupon_redemptions where coupon_id=$1 and status<>'released'", [cp.id, customerId]);
  if (cp.total_limit && u.n >= cp.total_limit) no('COUPON_USED_UP', 'الكوبون انتهى العدد المتاح منه', 'Coupon has been fully redeemed'); if (cp.per_customer && u.mine >= cp.per_customer) no('COUPON_USED', 'استخدمت الكوبون ده قبل كده', 'You already used this coupon');
  if (cp.first_trip_only && (await c.one("select 1 from trips where customer_id=$1 and status='completed' limit 1", [customerId]))) no('COUPON_FIRST', 'الكوبون للمشوار الأول فقط', 'Coupon is for first trips only'); return cp;
}
export async function quote({ customerId, pickup, dest, coupon }, c = { one }, lock = false) {
  const city = await serviceCity([pickup, dest]); const fare = await activeFare(city.id); if (!fare) throw bad('NO_FARE', `التسعيرة في ${city.name_ar} لسه ما اتفعّلت`, `Fares are not active in ${city.name_en} yet`);
  const r = await routeOrFail(city.slug, [[pickup.lat, pickup.lng], [dest.lat, dest.lng]]); if (r.distance_m < 50) throw bad('TOO_SHORT', 'الوجهة قريبة جداً من موقعك', 'Destination is too close to the pickup');
  if (fare.max_distance_km && r.distance_m > fare.max_distance_km * 1000) throw bad('TOO_LONG', `أطول مشوار مسموح ${fare.max_distance_km} كم`, `The maximum trip is ${fare.max_distance_km} km`);
  const s = await getSettings(city.id); let cp = null; if (coupon) cp = await couponFor(c, coupon, { customerId, cityId: city.id, base: fareFor(fare, r.distance_m) }, lock);
  const cancelFee = (await approved('cancel_fee')) ? s.cancellation.fee_after_arrival : 0;
  return { city, fare, settings: s, coupon: cp, route: r, cancel_fee: cancelFee, ...breakdown(fare, s.commission, r.distance_m, cp) };
}
export const pointName = async (slug, cityId, p) => { if (p.name) return p.name; const n = await one('select name_ar, name_en from places where city_id=$1 and lat between $2-0.004 and $2+0.004 and lng between $3-0.004 and $3+0.004 order by geo_dist(lat,lng,$2,$3)/weight limit 1', [cityId, p.lat, p.lng]); const road = roadName(slug, [p.lat, p.lng]); const near = n?.name_ar || n?.name_en; return road && near && road !== near ? `${road} — قرب ${near}` : road || (near ? `قرب ${near}` : 'موقع على الخريطة'); };
export { conflict };
