// Real-time: PostgreSQL NOTIFY (sent only when a transaction commits) → every server instance → WebSocket clients.
import pg from 'pg'; import { WebSocketServer } from 'ws'; import { config } from './config.js'; import { q } from './db.js';
const socks = new Map(); // topic → Set(ws)
const pendingLocs = new Map();
export const emit = (c, topics, type, data = {}) => c.q('select pg_notify($1,$2)', ['jockey', JSON.stringify({ topics: [].concat(topics), type, data })]);
function deliver(m) {
  if (m.type === 'driver_loc' && m.topics.includes('admin')) { pendingLocs.set(m.data.id, m.data); m.topics = m.topics.filter((t) => t !== 'admin'); }
  const s = JSON.stringify({ type: m.type, data: m.data }); for (const t of m.topics) for (const ws of socks.get(t) || []) { if (t === 'admin' && !ws.sees(m)) continue; if (ws.readyState === 1 && ws.bufferedAmount < 1e6) ws.send(s); }
}
export const online = () => Object.fromEntries([...socks].reduce((m, [t, s]) => m.set(t.split(':')[0], (m.get(t.split(':')[0]) || 0) + s.size), new Map()));
let listener, stopped = false;
async function listen() {
  if (stopped) return; listener = new pg.Client({ connectionString: config.databaseUrl, ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined, keepAlive: true });
  const again = () => { if (!stopped) setTimeout(() => listen().catch(() => {}), 1000); }; let once = false; const drop = () => { if (!once) { once = true; again(); } };
  listener.on('error', drop); listener.on('end', drop); listener.on('notification', (n) => { try { deliver(JSON.parse(n.payload)); } catch (e) { console.error(e); } });
  try { await listener.connect(); await listener.query('listen jockey'); for (const s of socks.values()) for (const ws of s) if (ws.readyState === 1) ws.send('{"type":"resync"}'); } catch { drop(); }
}
export async function attach(server, authenticate, onLocation) {
  await listen();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  server.on('upgrade', async (req, socket, head) => {
    try {
      const u = new URL(req.url, 'http://x'); const kill = () => { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); };
      if (u.pathname !== '/ws') return kill(); const origin = req.headers.origin; if (origin && new URL(origin).host !== (req.headers['x-forwarded-host'] || req.headers.host)) return kill();
      const user = await authenticate(req, u.searchParams.get('scope')); if (!user) return kill();
      wss.handleUpgrade(req, socket, head, (ws) => {
        const topic = user.scope === 'admin' ? 'admin' : `${user.scope}:${user.id}`; if (!socks.has(topic)) socks.set(topic, new Set()); socks.get(topic).add(ws);
        ws.sees = (m) => user.scope !== 'admin' || ((!m.data?.city_id || !user.city_ids || user.city_ids.includes(m.data.city_id)) && (!m.data?.perm || user.perms.has(m.data.perm)));
        ws.sessionId = user.session_id; ws.alive = true; ws.on('pong', () => { ws.alive = true; }); ws.on('error', () => {}); ws.on('close', () => socks.get(topic)?.delete(ws));
        let last = 0; ws.on('message', async (raw) => { if (user.scope !== 'driver') return; const now = Date.now(); if (now - last < 500) return; last = now; try { const m = JSON.parse(raw); if (m.type === 'loc') await onLocation(user, [m]); } catch { /* bad frame */ } });
        ws.send('{"type":"hello"}');
      });
    } catch { socket.destroy(); }
  });
  // heartbeat also drops sockets whose session was revoked
  const hb = setInterval(async () => { const all = [...socks.values()].flatMap((s) => [...s]); for (const ws of all) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } if (all.length) { const ok = new Set((await q('select id from sessions where id = any($1) and revoked_at is null and expires_at>now()', [all.map((w) => w.sessionId)]).catch(() => all.map((w) => ({ id: w.sessionId })))).map((r) => r.id)); for (const ws of all) if (!ok.has(ws.sessionId)) ws.close(4001, 'session'); } }, 25000);
  const locs = setInterval(() => { if (!pendingLocs.size) return; const list = [...pendingLocs.values()]; pendingLocs.clear(); for (const ws of socks.get('admin') || []) { if (!ws.sees({ data: { perm: 'ops.view' } })) continue; const mine = list.filter((d) => ws.sees({ data: { city_id: d.city_id } })); if (mine.length && ws.readyState === 1) ws.send(JSON.stringify({ type: 'driver_locs', data: mine })); } }, 2000);
  return async () => { stopped = true; clearInterval(hb); clearInterval(locs); for (const s of socks.values()) for (const ws of s) ws.terminate(); await listener?.end().catch(() => {}); };
}
