import { bad } from './errors.js';
const f = (k, ar, en) => bad('INVALID_' + k.toUpperCase(), ar, en, { field: k });
export const v = {
  str(b, k, { min = 1, max = 200, opt = false, label = k } = {}) { let s = b?.[k]; if (s === undefined || s === null || s === '') { if (opt) return null; throw f(k, `الحقل مطلوب: ${label}`, `Required: ${k}`); } if (typeof s !== 'string' && typeof s !== 'number') throw f(k, `قيمة غير صحيحة: ${label}`, `Invalid ${k}`); s = String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim(); if (s.length < min || s.length > max) throw f(k, `${label}: الطول بين ${min} و ${max} حرف`, `${k}: length must be ${min}–${max}`); return s; },
  num(b, k, { min = -Infinity, max = Infinity, opt = false, int = false, label = k } = {}) { const r = b?.[k]; if (r === undefined || r === null || r === '') { if (opt) return null; throw f(k, `الحقل مطلوب: ${label}`, `Required: ${k}`); } const n = typeof r === 'boolean' || typeof r === 'object' ? NaN : Number(r); if (!Number.isFinite(n) || (int && !Number.isSafeInteger(n)) || n < min || n > max) throw f(k, `قيمة غير صحيحة: ${label}`, `Invalid ${k}`); return n; },
  int(b, k, o = {}) { return v.num(b, k, { ...o, int: true }); },
  money(b, k, o = {}) { return v.num(b, k, { min: 0, max: 1e12, ...o, int: true }); },
  bool(b, k) { return b?.[k] === true || b?.[k] === 'true'; },
  one(b, k, list, { opt = false } = {}) { const s = b?.[k]; if (opt && (s === undefined || s === null || s === '')) return null; if (!list.includes(s)) throw f(k, `قيمة غير صحيحة: ${k}`, `Invalid ${k}`); return s; },
  date(b, k, { opt = false } = {}) { const s = b?.[k]; if (opt && !s) return null; const d = new Date(s); if (!s || Number.isNaN(+d)) throw f(k, 'تاريخ غير صحيح', `Invalid ${k}`); return d.toISOString(); },
  day(b, k, { opt = false } = {}) { const s = b?.[k]; if (opt && !s) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '') || Number.isNaN(+new Date(s))) throw f(k, 'تاريخ غير صحيح', `Invalid ${k}`); return s; },
  point(b, k) { const p = b?.[k]; const lat = v.num(p, 'lat', { min: -90, max: 90 }), lng = v.num(p, 'lng', { min: -180, max: 180 }); return { lat, lng, name: v.str(p, 'name', { opt: true, max: 160 }) }; },
  /** Sudanese mobiles in any usual form → 249XXXXXXXXX. Other countries can be added to COUNTRIES. */
  phone(b, k = 'phone') { const raw = String(b?.[k] ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[\s\-()]/g, ''); for (const c of COUNTRIES) { const m = c.re.exec(raw); if (m) return c.code + m[1]; } throw f(k, 'اكتب رقم موبايل سوداني صحيح، مثال: 0912345678', 'Enter a valid Sudanese mobile number, e.g. 0912345678'); },
};
const COUNTRIES = [{ code: '249', re: /^(?:\+?249|00249|0)?([19]\d{8})$/ }];
export const showPhone = (p) => (p?.startsWith('249') ? '0' + p.slice(3) : '+' + p);
