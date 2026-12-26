import { q, one, tx } from './db.js';
/** Defaults. Global values live in `settings`, per-city overrides in cities.settings. Anything the owner has not decided is null / off. */
export const DEFAULTS = {
  commission: { customer_pct: 1, driver_pct: 1 },
  dispatch: { group_size: 3, offer_seconds: 60, radius_km: 6, max_rounds: 6, search_timeout_s: 420, no_driver_wait_s: 45, location_stale_s: 150 },
  gps: { online_s: 30, offered_s: 10, accepted_s: 5, trip_s: 3 },
  cancellation: { fee_after_arrival: 0, driver_share_pct: 0 },
  violations: { before_arrival: 1, after_arrival: 2, repeat_window_days: 7, repeat_extra: 1, expire_days: 30, suspend_points: 6, suspend_hours: 24 },
  wallet: { min_topup: 1000, max_topup: 5000000, min_withdrawal: 1000 },
  otp: { ttl_s: 300, resend_s: 60, attempts: 5, per_phone_hour: 5, per_ip_hour: 20 },
  presence: { auto_offline_min: 10 },
  retention: { trip_locations_days: 60, otp_days: 2, notifications_days: 120, errors_days: 30 },
  contact: { share_phone: false, support_phone: '' },
  destination_change: { seconds: 60 },
  driver_docs: { required: [] },
};
/** Limits applied when staff edit settings: [min, max]. */
export const LIMITS = { 'commission.customer_pct': [0, 30], 'commission.driver_pct': [0, 50], 'dispatch.group_size': [1, 10], 'dispatch.offer_seconds': [5, 300], 'dispatch.radius_km': [0.5, 50], 'dispatch.max_rounds': [1, 50], 'dispatch.search_timeout_s': [30, 3600], 'dispatch.no_driver_wait_s': [0, 600], 'dispatch.location_stale_s': [20, 3600], 'gps.online_s': [5, 300], 'gps.offered_s': [2, 120], 'gps.accepted_s': [2, 60], 'gps.trip_s': [1, 60], 'cancellation.fee_after_arrival': [0, 1e6], 'cancellation.driver_share_pct': [0, 100], 'violations.suspend_points': [1, 1000], 'violations.suspend_hours': [1, 8760], 'violations.repeat_window_days': [1, 365], 'violations.expire_days': [1, 3650], 'otp.ttl_s': [60, 1800], 'otp.resend_s': [20, 600], 'otp.attempts': [3, 10], 'otp.per_phone_hour': [1, 50], 'otp.per_ip_hour': [1, 1000], 'presence.auto_offline_min': [2, 240], 'retention.trip_locations_days': [1, 3650], 'destination_change.seconds': [10, 600] };
let cache = null, at = 0;
export const bustSettings = () => { cache = null; };
async function load() { if (!cache || Date.now() - at > 5000) { const [g, c, d] = await Promise.all([q('select key, value from settings'), q('select id, settings from cities'), q('select key, status, value from owner_decisions')]); cache = { g: Object.fromEntries(g.map((r) => [r.key, r.value])), c: new Map(c.map((r) => [r.id, r.settings])), d: Object.fromEntries(d.map((r) => [r.key, r])) }; at = Date.now(); } return cache; }
export async function getSettings(cityId) { const s = await load(); const out = {}; for (const k in DEFAULTS) out[k] = { ...DEFAULTS[k], ...(s.g[k] || {}), ...(s.c.get(Number(cityId))?.[k] || {}) }; return out; }
export async function decision(key) { return (await load()).d[key] || { status: 'pending', value: {} }; }
export const approved = async (key) => (await decision(key)).status === 'approved';
/** Validate a settings patch against defaults (unknown keys and wrong types are refused). */
export function checkPatch(group, patch) {
  if (!DEFAULTS[group] || typeof patch !== 'object' || !patch) return 'unknown group'; for (const [k, val] of Object.entries(patch)) { if (!(k in DEFAULTS[group])) return `unknown setting ${group}.${k}`; const d = DEFAULTS[group][k]; if (typeof d === 'number') { if (typeof val !== 'number' || !Number.isFinite(val)) return `${group}.${k} must be a number`; const l = LIMITS[`${group}.${k}`] || [0, 1e12]; if (val < l[0] || val > l[1]) return `${group}.${k} must be between ${l[0]} and ${l[1]}`; } else if (Array.isArray(d) ? !Array.isArray(val) : typeof val !== typeof d) return `${group}.${k} has the wrong type`; } return null;
}
export { one, tx };
