import path from 'node:path'; import fs from 'node:fs';
const root = path.join(import.meta.dirname, '..');
// tiny .env loader (values already in the environment win)
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile) && !process.env.JOCKEY_NO_ENV_FILE) for (const l of fs.readFileSync(envFile, 'utf8').split('\n')) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(l); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
const e = process.env; const num = (k, d) => (e[k] ? Number(e[k]) : d);
const env = e.APP_ENV || 'development';
export const config = {
  root, env, prod: env === 'production', port: num('PORT', 8080),
  databaseUrl: e.DATABASE_URL || 'postgres://jockey:jockey@127.0.0.1:5432/jockey', dbSsl: e.DB_SSL === 'true', poolSize: num('DB_POOL', 20),
  publicUrl: (e.PUBLIC_URL || '').replace(/\/$/, ''), secret: e.APP_SECRET || (env === 'development' ? 'dev-only-secret-change-me-dev-only' : ''),
  demo: e.DEMO_MODE === 'true', trustProxy: num('TRUST_PROXY', 1), secureCookies: e.SECURE_COOKIES ? e.SECURE_COOKIES === 'true' : env !== 'development',
  storageDir: path.resolve(root, e.STORAGE_DIR || 'data/files'), geoDir: path.resolve(root, e.GEO_DIR || 'geo'),
  router: e.ROUTER || 'embedded', osrmUrl: (e.OSRM_URL || '').replace(/\/$/, ''), snapMetres: num('SNAP_METRES', 600),
  otpProvider: e.OTP_PROVIDER || '', otpHttpUrl: e.OTP_HTTP_URL || '', otpHttpToken: e.OTP_HTTP_TOKEN || '',
  waToken: e.WHATSAPP_ACCESS_TOKEN || '', waPhoneId: e.WHATSAPP_PHONE_NUMBER_ID || '', waTemplate: e.WHATSAPP_TEMPLATE_NAME || '', waLang: e.WHATSAPP_TEMPLATE_LANG || 'ar',
  vapidPublic: e.VAPID_PUBLIC_KEY || '', vapidPrivate: e.VAPID_PRIVATE_KEY || '', vapidSubject: e.VAPID_SUBJECT || '',
  aiBaseUrl: (e.AI_BASE_URL || '').replace(/\/$/, ''), aiModel: e.AI_MODEL || '', aiKey: e.AI_API_KEY || '',
  rateLimit: e.RATE_LIMIT !== 'off', jobs: e.JOBS !== 'off',
};
export function assertConfig() {
  const bad = [];
  if (config.secret.length < 32) bad.push('APP_SECRET must be set (32+ characters)');
  if (config.prod && config.demo) bad.push('DEMO_MODE is not allowed when APP_ENV=production');
  if (config.prod && config.otpProvider === 'console') bad.push('OTP_PROVIDER=console is not allowed in production');
  if (config.prod && !config.rateLimit) bad.push('RATE_LIMIT=off is not allowed in production');
  if (config.router === 'osrm' && !config.osrmUrl) bad.push('OSRM_URL is required when ROUTER=osrm');
  if (bad.length) { console.error('Configuration error:\n - ' + bad.join('\n - ')); process.exit(1); }
}
