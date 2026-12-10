/**
 * Builds data/fleet.json: FICTIONAL demo ambulances for the dispatcher's
 * "Nearby ambulances" module. Not real vehicles, stations or statuses.
 *
 *   - A hand-placed set around Electronic City, Bengaluru (the pitch example).
 *   - Three units near every seeded city corridor, so recommendation works on any road:
 *     placed at 20% / 55% / 90% along the road, ~400 m off it, one of them busy.
 *
 * Run: npm run make-fleet
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const corridorsDir = path.join(root, 'data', 'corridors');

const units = [
  // Six demo ambulances across Bengaluru (hand-placed, fictional)
  { id: 'BLR-EC-01', label: 'Ambulance A', station: 'Electronic City', city: 'Bengaluru', lat: 12.8462, lon: 77.6715, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-SB-02', label: 'Ambulance B', station: 'Silk Board', city: 'Bengaluru', lat: 12.9170, lon: 77.6230, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-KR-03', label: 'Ambulance C', station: 'Koramangala', city: 'Bengaluru', lat: 12.9352, lon: 77.6245, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-MH-04', label: 'Ambulance D', station: 'Marathahalli', city: 'Bengaluru', lat: 12.9569, lon: 77.7011, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-HB-05', label: 'Ambulance E', station: 'Hebbal', city: 'Bengaluru', lat: 13.0358, lon: 77.5970, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-MJ-06', label: 'Ambulance F', station: 'Majestic', city: 'Bengaluru', lat: 12.9767, lon: 77.5713, vehicleType: 'BLS', status: 'available' },
];

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
const hav = (a, b) => {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Point at fraction t along the road, pushed `off` metres to the left (+) or right (-). */
function along(points, t, off) {
  const cum = [0];
  for (let i = 1; i < points.length; i += 1) cum.push(cum[i - 1] + hav(points[i - 1], points[i]));
  const d = cum[cum.length - 1] * t;
  let i = 1;
  while (i < points.length - 1 && cum[i] < d) i += 1;
  const [a, b] = [points[i - 1], points[i]];
  const f = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  const lat = a[0] + (b[0] - a[0]) * f;
  const lon = a[1] + (b[1] - a[1]) * f;
  // Unit normal (left of travel A→B) in metres → degrees.
  const dy = (b[0] - a[0]) * 111320;
  const dx = (b[1] - a[1]) * 111320 * Math.cos(rad(lat));
  const n = Math.hypot(dx, dy) || 1;
  return { lat: +(lat + ((dx / n) * off) / 111320).toFixed(6), lon: +(lon + ((-dy / n) * off) / (111320 * Math.cos(rad(lat)))).toFixed(6) };
}

const letters = ['1', '2', '3'];
for (const dir of fs.readdirSync(corridorsDir).sort()) {
  if (dir.startsWith('bengaluru')) continue; // Bengaluru: the six hand-placed units
  const metaFile = path.join(corridorsDir, dir, 'meta.json');
  const roadFile = path.join(corridorsDir, dir, 'road.json');
  if (!fs.existsSync(metaFile) || !fs.existsSync(roadFile)) continue;
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const road = JSON.parse(fs.readFileSync(roadFile, 'utf8'));
  const pts = road.points || [];
  if (pts.length < 2) continue;
  const short = (s) => String(s || '').replace(/ side$/i, '');
  [[0.5, 400, 'available', 'ALS', meta.name || dir]]
    .forEach(([t, off, status, vehicleType, near], k) => {
      units.push({
        id: `${dir.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 24)}-${letters[k]}`,
        label: units.some((x) => x.label === `Unit ${near}`) ? `Unit ${near} (${meta.name || dir})` : `Unit ${near}`,
        station: `Near ${near} (demo)`,
        city: meta.city || '',
        ...along(pts, t, off),
        vehicleType,
        status,
      });
    });
}

const out = {
  note: 'FICTIONAL demo fleet: positions, stations and statuses are invented for the prototype. Not live ambulance data.',
  generated: new Date().toISOString().slice(0, 10),
  units,
};
fs.writeFileSync(path.join(root, 'data', 'fleet.json'), `${JSON.stringify(out, null, 1)}\n`);
console.log(`[fleet] wrote ${units.length} demo ambulances to data/fleet.json`);
