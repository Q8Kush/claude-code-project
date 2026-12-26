// Cut the geojson layers into gzipped vector tiles, packed in one file per city: geo/<city>.tiles
// Usage: node scripts/geo/tiles.js <work-dir>
import fs from 'node:fs'; import zlib from 'node:zlib'; import path from 'node:path';
import geojsonvt from 'geojson-vt'; import vtpbf from 'vt-pbf';
const work = process.argv[2], root = path.join(import.meta.dirname, '../..');
const cities = JSON.parse(fs.readFileSync(path.join(root, 'geo/cities.json')));
const gv = (d, o) => new geojsonvt(d, o);
const MIN = 9, MAX = 14;
const minz = { motorway: 9, trunk: 9, primary: 9, secondary: 10, tertiary: 11, unclassified: 12, residential: 12, living_street: 13 };
const lon2x = (l, z) => Math.floor((l + 180) / 360 * 2 ** z), lat2y = (l, z) => { const r = l * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
for (const [c, m] of Object.entries(cities)) {
  if (process.argv[3] && process.argv[3] !== c) continue;
  const idx = {}; const chunks = []; let off = 0;
  const layers = ['land', 'water', 'rail', 'roads', 'labels'].map((k) => [k, JSON.parse(fs.readFileSync(path.join(work, `${c}_${k}.geojson`)))]);
  for (let z = MIN; z <= MAX; z++) {
    const tix = layers.map(([k, fc]) => {
      const f = fc.features.filter((x) => k === 'roads' ? (minz[x.properties.c] ?? 14) <= z : k === 'labels' ? (x.properties.k === 'city' ? true : x.properties.k === 'hood' ? z >= 11 : z >= 14) : k === 'land' ? z >= 11 : true);
      return [k, f.length ? gv({ type: 'FeatureCollection', features: f }, { maxZoom: z, indexMaxZoom: 0, indexMaxPoints: 0, tolerance: z === MAX ? 2 : 4, buffer: 64 }) : null];
    });
    const [w, s, e, n] = m.bbox;
    for (let x = lon2x(w, z); x <= lon2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
      const L = {};
      for (const [k, t] of tix) { const tt = t?.getTile(z, x, y); if (tt?.features?.length) L[k] = tt; }
      if (!Object.keys(L).length) continue;
      const b = zlib.gzipSync(Buffer.from((vtpbf.default || vtpbf).fromGeojsonVt(L, { version: 2 })), { level: 9 });
      idx[`${z}/${x}/${y}`] = [off, b.length]; chunks.push(b); off += b.length;
    }
  }
  const head = Buffer.from(JSON.stringify({ min: MIN, max: MAX, bbox: m.bbox, idx })); const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  fs.writeFileSync(path.join(root, `geo/${c}.tiles`), Buffer.concat([len, head, ...chunks]));
  console.log(c, Object.keys(idx).length, 'tiles', (off / 1e6).toFixed(1), 'MB');
}
