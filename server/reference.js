// Reference data every installation needs. Contains no prices and no demo data.
import fs from 'node:fs'; import path from 'node:path'; import { config } from './config.js';
export const PERMS = [
  ['dashboard.view', 'عرض لوحة المؤشرات', 'View dashboard', 'ops'], ['ops.view', 'مركز العمليات الحي', 'Live operations', 'ops'], ['trips.view', 'عرض المشاوير', 'View trips', 'ops'], ['trips.manage', 'التدخل في المشاوير (إلغاء)', 'Intervene in trips', 'ops', 1],
  ['customers.view', 'عرض العملاء', 'View customers', 'people'], ['customers.manage', 'إيقاف وتعديل العملاء', 'Manage customers', 'people', 1], ['drivers.view', 'عرض السائقين', 'View drivers', 'people'], ['drivers.docs', 'فتح مستندات السائقين', 'Open driver documents', 'people', 1], ['drivers.approve', 'اعتماد السائقين', 'Approve drivers', 'people', 1], ['drivers.suspend', 'إيقاف السائقين ومراجعة المخالفات', 'Suspend drivers & review violations', 'people', 1],
  ['finance.view', 'عرض المركز المالي', 'View finance', 'finance'], ['finance.topups', 'مراجعة الإيداعات', 'Review deposits', 'finance', 1], ['finance.withdrawals', 'مراجعة السحوبات والتسويات', 'Review withdrawals & settlements', 'finance', 1], ['finance.adjust', 'طلب استرداد أو تصحيح', 'Request refund / correction', 'finance', 1], ['finance.adjust_approve', 'اعتماد الاسترداد والتصحيح', 'Approve refund / correction', 'finance', 1], ['finance.waive', 'التنازل عن رسوم الإلغاء', 'Waive cancellation fees', 'finance', 1],
  ['cities.manage', 'إدارة المدن والمناطق', 'Manage cities & zones', 'setup', 1], ['fares.manage', 'إدارة التسعيرة', 'Manage fares', 'setup', 1], ['settings.manage', 'إعدادات التشغيل', 'Operating settings', 'setup', 1], ['promos.manage', 'الكوبونات والدعوات', 'Coupons & referrals', 'growth'], ['broadcast.send', 'إرسال إشعارات جماعية', 'Send broadcasts', 'growth', 1],
  ['support.view', 'عرض الشكاوى والدعم', 'View support', 'support'], ['support.manage', 'الرد على التذاكر والبت في الشكاوى', 'Handle tickets', 'support'], ['reports.view', 'التقارير', 'Reports', 'reports'], ['reports.export', 'تصدير التقارير', 'Export reports', 'reports', 1],
  ['ai.use', 'مكتب جوكي الذكي', 'AI office', 'ai'], ['staff.manage', 'الموظفين والصلاحيات', 'Staff & permissions', 'system', 1], ['audit.view', 'سجل النشاط وصحة النظام', 'Audit log & system health', 'system', 1], ['decisions.approve', 'قرارات المالك', 'Owner decisions', 'system', 1],
];
export const ROLES = {
  super_admin: ['المدير العام', 'Super Admin', PERMS.map((p) => p[0])],
  operations: ['مدير العمليات', 'Operations Manager', ['dashboard.view', 'ops.view', 'trips.view', 'trips.manage', 'customers.view', 'customers.manage', 'drivers.view', 'drivers.docs', 'drivers.approve', 'drivers.suspend', 'cities.manage', 'support.view', 'support.manage', 'reports.view', 'reports.export', 'ai.use']],
  finance: ['المدير المالي', 'Finance Manager', ['dashboard.view', 'trips.view', 'customers.view', 'drivers.view', 'finance.view', 'finance.topups', 'finance.withdrawals', 'finance.adjust', 'finance.waive', 'reports.view', 'reports.export']],
  support: ['خدمة العملاء', 'Customer Support', ['trips.view', 'customers.view', 'drivers.view', 'support.view', 'support.manage']],
  approvals: ['مسؤول اعتماد السائقين', 'Driver Approval Officer', ['drivers.view', 'drivers.docs', 'drivers.approve']],
  marketing: ['مدير التسويق', 'Marketing Manager', ['dashboard.view', 'promos.manage', 'broadcast.send', 'reports.view']],
  analyst: ['محلل بيانات', 'Analyst', ['dashboard.view', 'trips.view', 'reports.view', 'reports.export']],
};
export const DECISIONS = ['cash_commission', 'driver_coupons', 'cancel_fee', 'fares', 'otp', 'epayment', 'transfers', 'driver_docs', 'ai_roles', 'hosting'];
const AI = [
  ['muhannad', 'مهند', 'Muhannad', 'مدير العمليات', 'Operations Manager', ['مراقبة التشغيل', 'تنسيق الفريق وتوزيع المهام', 'التقرير اليومي', 'اكتشاف الاختناقات'], ['ops_summary', 'dispatch_quality', 'open_items', 'delegate', 'compile'], '#F5B800'],
  ['tala', 'تالا', 'Tala', 'المحللة المالية', 'Financial Analyst', ['تحليل الإيرادات', 'مراجعة العمولات', 'اكتشاف فروقات الدفاتر', 'التقارير المالية'], ['revenue', 'commissions', 'integrity', 'pending_money', 'propose_fare'], '#12A150'],
  ['sarah', 'سارة', 'Sarah', 'خدمة العملاء', 'Customer Support', ['تصنيف الشكاوى', 'اقتراح الردود', 'تحليل عدم الرضا'], ['tickets', 'suggest_reply', 'low_ratings'], '#E8590C'],
  ['mohammed', 'محمد', 'Mohammed', 'محلل البيانات', 'Data Analyst', ['تحليل حجم المشاوير', 'نشاط السائقين', 'التوقعات', 'الاتجاهات'], ['trip_volume', 'driver_activity', 'forecast', 'peak_hours'], '#1C7ED6'],
  ['layan', 'ليان', 'Layan', 'مراقبة التشغيل', 'Operations Monitoring', ['مراقبة الإلغاءات', 'تأخير السائقين', 'السلوك غير المعتاد', 'التنبيهات'], ['cancellations', 'delays', 'anomalies', 'propose_suspension'], '#7048E8'],
  ['salem', 'سالم', 'Salem', 'التسويق والنمو', 'Marketing & Growth', ['تحليل الحملات', 'اقتراح العروض', 'أداء الدعوات', 'استراتيجيات النمو'], ['campaigns', 'referral_perf', 'growth', 'propose_coupon'], '#D6336C'],
];
export async function syncReference(c) {
  for (const [k, ar, en, g, s] of PERMS) await c.run('insert into permissions values ($1,$2,$3,$4,$5) on conflict (key) do update set ar=$2,en=$3,grp=$4,sensitive=$5', [k, ar, en, g, !!s]);
  for (const [k, [ar, en, perms]] of Object.entries(ROLES)) {
    const r = await c.one('insert into roles(key,name_ar,name_en,system) values ($1,$2,$3,true) on conflict (key) do nothing returning id', [k, ar, en]);
    if (r) await c.run('insert into role_permissions select $1, unnest($2::text[])', [r.id, perms]);
  }
  await c.run("insert into role_permissions select r.id, p.key from roles r, permissions p where r.key='super_admin' on conflict do nothing");
  for (const k of DECISIONS) await c.run('insert into owner_decisions(key) values ($1) on conflict do nothing', [k]);
  for (const [i, [k, ar, en, rar, ren, duties, tools, color]] of AI.entries()) await c.run('insert into ai_employees(key,name_ar,name_en,role_ar,role_en,duties,tools,color,sort) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (key) do update set tools=$7', [k, ar, en, rar, ren, JSON.stringify(duties), tools, color, i]);
  const cities = JSON.parse(fs.readFileSync(path.join(config.geoDir, 'cities.json'), 'utf8'));
  for (const [slug, m] of Object.entries(cities)) {
    const row = await c.one('insert into cities(slug,name_ar,name_en,center_lat,center_lng,boundary) values ($1,$2,$3,$4,$5,$6) on conflict (slug) do nothing returning id', [slug, m.ar, m.en, m.center[1], m.center[0], JSON.stringify(m.boundary)]);
    if (row) await loadPlaces(c, row.id, slug);
  }
}
export async function loadPlaces(c, cityId, slug) {
  const f = path.join(config.geoDir, `${slug}.places.json`); if (!fs.existsSync(f)) return 0; const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  await c.run("delete from places where city_id=$1 and source='osm'", [cityId]);
  await c.run(`insert into places(city_id,name_ar,name_en,kind,lng,lat,weight,search) select $1, r->>0, r->>1, r->>2, (r->>3)::float8, (r->>4)::float8, (r->>5)::real, norm_ar(concat_ws(' ', r->>0, r->>1)) from jsonb_array_elements($2::jsonb) r`, [cityId, JSON.stringify(p)]); return p.length;
}
