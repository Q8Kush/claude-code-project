// Self-hosted road routing over OpenStreetMap data (geo/<city>.graph.gz). No external service, no per-request cost.
// Set ROUTER=osrm + OSRM_URL to switch to your own OSRM server; the rest of the platform does not change.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { config } from './config.js';

const graphs = new Map();
const R = 6371000, rad = Math.PI / 180;
export const haversine = (a, b) => { const p = (b[0] - a[0]) * rad, q = (b[1] - a[1]) * rad; const s = Math.sin(p / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(q / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
export class RoutingError extends Error {}

class Graph {
  constructor(file) {
    const b = zlib.gunzipSync(fs.readFileSync(file)); const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    const hl = new DataView(ab).getUint32(4, true); const h = JSON.parse(Buffer.from(ab, 8, hl).toString()); let o = 8 + hl;
    const take = (n) => { const a = new Int32Array(ab, o, n); o += n * 4; return a; };
    const { nodes: N, edges: E } = h; this.N = N; this.E = E; this.names = h.names; this.classes = h.classes; this.speeds = h.speeds.map((k) => k / 3.6);
    this.maxSpeed = Math.max(...this.speeds);
    this.nc = take(N * 2); this.from = take(E); this.to = take(E); this.len = take(E); this.flags = take(E); this.name = take(E); this.off = take(E + 1); this.pts = take(h.pts * 2);
    // adjacency (CSR): edge id * 2 + direction
    const deg = new Int32Array(N + 1); const each = (cb) => { for (let e = 0; e < E; e++) { const f = this.flags[e]; if (!(f & 16)) cb(this.from[e], e * 2); if (!(f & 32)) cb(this.to[e], e * 2 + 1); } };
    each((n) => deg[n + 1]++); for (let i = 0; i < N; i++) deg[i + 1] += deg[i]; this.adjOff = deg; this.adj = new Int32Array(deg[N]); const c = deg.slice(); each((n, v) => { this.adj[c[n]++] = v; });
    // spatial grid (~220 m cells) for snapping
    this.cell = 2000; this.grid = new Map();
    for (let e = 0; e < E; e++) { let last = null; for (let i = this.off[e]; i < this.off[e + 1] - 1; i++) { const x0 = this.pts[i * 2], y0 = this.pts[i * 2 + 1], x1 = this.pts[i * 2 + 2], y1 = this.pts[i * 2 + 3]; const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / this.cell)); for (let s = 0; s <= steps; s++) { const k = this.key(x0 + (x1 - x0) * s / steps, y0 + (y1 - y0) * s / steps); if (k !== last) { let g = this.grid.get(k); if (!g) this.grid.set(k, g = []); if (g[g.length - 1] !== e) g.push(e); last = k; } } } }
    this.g = new Float64Array(N); this.stamp = new Int32Array(N); this.done = new Int32Array(N); this.prev = new Int32Array(N); this.run = 0;
  }
  key(x, y) { return Math.floor(x / this.cell) * 1e6 + Math.floor(y / this.cell); }
  sp(e) { return this.speeds[this.flags[e] & 15]; }
  /** Nearest road point to [lat, lng] within max metres. */
  snap(p, max) {
    const x = p[1] * 1e6, y = p[0] * 1e6, kx = Math.cos(p[0] * rad) * 0.11132, ky = 0.11132; let best = null; const rings = Math.ceil(max / 210) + 1; const seen = new Set();
    for (let r = 0; r <= rings; r++) {
      if (best && best.d < (r - 1) * 200) break;
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        for (const e of this.grid.get(this.key(x + i * this.cell, y + j * this.cell)) || []) {
          if (seen.has(e)) continue; seen.add(e);
          for (let q = this.off[e]; q < this.off[e + 1] - 1; q++) {
            const ax = (this.pts[q * 2] - x) * kx, ay = (this.pts[q * 2 + 1] - y) * ky, bx = (this.pts[q * 2 + 2] - x) * kx, by = (this.pts[q * 2 + 3] - y) * ky, dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
            const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0, d = Math.hypot(ax + dx * t, ay + dy * t);
            if (!best || d < best.d) best = { d, e, q, t };
          }
        }
      }
    }
    if (!best || best.d > max) return null;
    const { e, q, t } = best; const px = this.pts[q * 2] + (this.pts[q * 2 + 2] - this.pts[q * 2]) * t, py = this.pts[q * 2 + 1] + (this.pts[q * 2 + 3] - this.pts[q * 2 + 1]) * t;
    let before = 0, tot = 0; for (let i = this.off[e]; i < this.off[e + 1] - 1; i++) { const s = haversine(this.pt(i), this.pt(i + 1)); if (i < q) before += s; else if (i === q) before += s * t; tot += s; }
    return { e, q, d: best.d, f: tot ? before / tot : 0, lat: py / 1e6, lng: px / 1e6 };
  }
  pt(i) { return [this.pts[i * 2 + 1] / 1e6, this.pts[i * 2] / 1e6]; }
  route(a, b) {
    const { len, flags, from, to, nc } = this; const s = a, t = b; const run = ++this.run; const L = (e) => len[e] / 10;
    let best = Infinity, bestEnd = -1, bestDir = 0, direct = false;
    if (s.e === t.e) { const fwd = t.f >= s.f; if (fwd ? !(flags[s.e] & 16) : !(flags[s.e] & 32)) { best = Math.abs(t.f - s.f) * L(s.e) / this.sp(s.e); direct = true; } }
    const h = (n) => haversine([nc[n * 2 + 1] / 1e6, nc[n * 2] / 1e6], [t.lat, t.lng]) / this.maxSpeed;
    const heap = new Heap(); const relax = (n, g, via) => { if (this.stamp[n] !== run || g < this.g[n]) { this.stamp[n] = run; this.g[n] = g; this.prev[n] = via; heap.push(g + h(n), n); } };
    if (!(flags[s.e] & 16)) relax(to[s.e], (1 - s.f) * L(s.e) / this.sp(s.e), -1);
    if (!(flags[s.e] & 32)) relax(from[s.e], s.f * L(s.e) / this.sp(s.e), -2);
    while (heap.n) {
      const [f, n] = heap.pop(); if (f >= best) break; if (this.done[n] === run) continue; this.done[n] = run; const g = this.g[n];
      if (n === from[t.e] && !(flags[t.e] & 16)) { const c = g + t.f * L(t.e) / this.sp(t.e); if (c < best) { best = c; bestEnd = n; bestDir = 0; direct = false; } }
      if (n === to[t.e] && !(flags[t.e] & 32)) { const c = g + (1 - t.f) * L(t.e) / this.sp(t.e); if (c < best) { best = c; bestEnd = n; bestDir = 1; direct = false; } }
      for (let i = this.adjOff[n]; i < this.adjOff[n + 1]; i++) { const v = this.adj[i], e = v >> 1; relax(v & 1 ? from[e] : to[e], g + L(e) / this.sp(e), v); }
    }
    if (best === Infinity) return null;
    let m = 0; const path = [[s.lat, s.lng]]; const add = (p) => { const l = path[path.length - 1]; if (l[0] !== p[0] || l[1] !== p[1]) path.push(p); };
    if (direct) { m = Math.abs(t.f - s.f) * L(s.e); if (t.f >= s.f) for (let i = s.q + 1; i <= t.q; i++) add(this.pt(i)); else for (let i = s.q; i > t.q; i--) add(this.pt(i)); } else {
      const seq = []; let n = bestEnd, v; while ((v = this.prev[n]) >= 0) { seq.push(v); const e = v >> 1; n = v & 1 ? to[e] : from[e]; } seq.reverse();
      if (v === -1) { m += (1 - s.f) * L(s.e); for (let i = s.q + 1; i < this.off[s.e + 1]; i++) add(this.pt(i)); } else { m += s.f * L(s.e); for (let i = s.q; i >= this.off[s.e]; i--) add(this.pt(i)); }
      for (const w of seq) { const e = w >> 1; m += L(e); if (w & 1) for (let i = this.off[e + 1] - 1; i >= this.off[e]; i--) add(this.pt(i)); else for (let i = this.off[e]; i < this.off[e + 1]; i++) add(this.pt(i)); }
      if (bestDir === 0) { m += t.f * L(t.e); for (let i = this.off[t.e]; i <= t.q; i++) add(this.pt(i)); } else { m += (1 - t.f) * L(t.e); for (let i = this.off[t.e + 1] - 1; i > t.q; i--) add(this.pt(i)); }
    }
    add([t.lat, t.lng]);
    return { distance_m: Math.round(m), duration_s: Math.round(best), path: path.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)]) };
  }
}
class Heap {
  constructor() { this.k = []; this.v = []; this.n = 0; }
  push(k, v) { let i = this.n++; const { k: K, v: V } = this; while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; } K[i] = k; V[i] = v; }
  pop() { const { k: K, v: V } = this; const r = [K[0], V[0]]; const n = --this.n; const k = K[n], v = V[n]; K.length = n; V.length = n; let i = 0; if (n) { for (;;) { let c = i * 2 + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; } K[i] = k; V[i] = v; } return r; }
}
export function graphFor(slug) {
  if (!graphs.has(slug)) { const f = path.join(config.geoDir, `${slug}.graph.gz`); graphs.set(slug, /^[a-z0-9_-]+$/.test(slug) && fs.existsSync(f) ? new Graph(f) : null); }
  return graphs.get(slug);
}
const cache = new Map();
/** Road route through points [[lat,lng], ...] in one city. Never falls back to a straight line: it throws instead. */
export async function roadRoute(slug, points) {
  const key = slug + JSON.stringify(points.map((p) => [p[0].toFixed(5), p[1].toFixed(5)])); if (cache.has(key)) return cache.get(key);
  const r = config.router === 'osrm' ? await osrm(points) : embedded(slug, points);
  cache.set(key, r); if (cache.size > 2000) cache.delete(cache.keys().next().value); return r;
}
function embedded(slug, points) {
  const g = graphFor(slug); if (!g) throw new RoutingError('NO_ROAD_DATA');
  const sn = points.map((p) => g.snap(p, config.snapMetres)); if (sn.some((x) => !x)) throw new RoutingError('TOO_FAR_FROM_ROAD');
  const out = { distance_m: 0, duration_s: 0, path: [], names: [] };
  for (let i = 0; i < sn.length - 1; i++) { const r = g.route(sn[i], sn[i + 1]); if (!r) throw new RoutingError('NO_ROUTE'); out.distance_m += r.distance_m; out.duration_s += r.duration_s; out.path.push(...(i ? r.path.slice(1) : r.path)); }
  return out;
}
async function osrm(points) {
  const res = await fetch(`${config.osrmUrl}/route/v1/driving/${points.map((p) => `${p[1]},${p[0]}`).join(';')}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(6000) });
  const j = await res.json().catch(() => null); const r = j?.routes?.[0]; if (!r) throw new RoutingError('NO_ROUTE');
  return { distance_m: Math.round(r.distance), duration_s: Math.round(r.duration), path: r.geometry.coordinates.map((c) => [c[1], c[0]]) };
}
/** Name of the closest named road (for addresses of map pins). */
export function roadName(slug, p) { const g = graphFor(slug); const s = g?.snap(p, 400); return s ? g.names[g.name[s.e]] || '' : ''; }
