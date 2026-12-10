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
  // Electronic City / Hosur Road, Bengaluru (hand-placed demo positions)
  { id: 'BLR-EC-01', label: 'Ambulance A', station: 'Electronic City Phase 1 (demo)', city: 'Bengaluru', lat: 12.8462, lon: 77.6715, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-EC-02', label: 'Ambulance B', station: 'Electronic City Phase 2 (demo)', city: 'Bengaluru', lat: 12.8385, lon: 77.6555, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-EC-03', label: 'Ambulance C', station: 'Kudlu Gate (demo)', city: 'Bengaluru', lat: 12.8801, lon: 77.6452, vehicleType: 'ALS', status: 'busy' },
  { id: 'BLR-EC-04', label: 'Ambulance D', station: 'Hebbagodi (demo)', city: 'Bengaluru', lat: 12.8318, lon: 77.6702, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-EC-05', label: 'Ambulance E', station: 'Begur (demo)', city: 'Bengaluru', lat: 12.8745, lon: 77.6262, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-EC-06', label: 'Ambulance F', station: 'Huskur (demo)', city: 'Bengaluru', lat: 12.8262, lon: 77.7012, vehicleType: 'ALS', status: 'off_duty' },
  { id: 'BLR-EC-07', label: 'Ambulance G', station: 'Bommanahalli (demo)', city: 'Bengaluru', lat: 12.9031, lon: 77.6248, vehicleType: 'ALS', status: 'available' },

  // Across Bengaluru city (hand-placed demo positions near each area)
  { id: 'BLR-01', label: 'Unit Malleshwaram', station: 'Malleshwaram (demo)', city: 'Bengaluru', lat: 13.0035, lon: 77.57, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-02', label: 'Unit Rajajinagar', station: 'Rajajinagar (demo)', city: 'Bengaluru', lat: 12.9915, lon: 77.5525, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-03', label: 'Unit Hebbal', station: 'Hebbal (demo)', city: 'Bengaluru', lat: 13.0358, lon: 77.597, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-04', label: 'Unit Yelahanka', station: 'Yelahanka (demo)', city: 'Bengaluru', lat: 13.1007, lon: 77.5963, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-05', label: 'Unit RT Nagar', station: 'RT Nagar (demo)', city: 'Bengaluru', lat: 13.0213, lon: 77.5946, vehicleType: 'BLS', status: 'busy' },
  { id: 'BLR-06', label: 'Unit Peenya', station: 'Peenya (demo)', city: 'Bengaluru', lat: 13.0285, lon: 77.5197, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-07', label: 'Unit Vijayanagar', station: 'Vijayanagar (demo)', city: 'Bengaluru', lat: 12.9719, lon: 77.534, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-08', label: 'Unit Majestic', station: 'Majestic (demo)', city: 'Bengaluru', lat: 12.9767, lon: 77.5713, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-09', label: 'Unit Basavanagudi', station: 'Basavanagudi (demo)', city: 'Bengaluru', lat: 12.9416, lon: 77.5737, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-10', label: 'Unit Jayanagar', station: 'Jayanagar (demo)', city: 'Bengaluru', lat: 12.9299, lon: 77.5826, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-11', label: 'Unit Banashankari', station: 'Banashankari (demo)', city: 'Bengaluru', lat: 12.9255, lon: 77.5468, vehicleType: 'BLS', status: 'off_duty' },
  { id: 'BLR-12', label: 'Unit MG Road', station: 'MG Road (demo)', city: 'Bengaluru', lat: 12.9756, lon: 77.6066, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-13', label: 'Unit Indiranagar', station: 'Indiranagar (demo)', city: 'Bengaluru', lat: 12.9719, lon: 77.6412, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-14', label: 'Unit Koramangala', station: 'Koramangala (demo)', city: 'Bengaluru', lat: 12.9352, lon: 77.6245, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-15', label: 'Unit HSR Layout', station: 'HSR Layout (demo)', city: 'Bengaluru', lat: 12.9116, lon: 77.6474, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-16', label: 'Unit Bellandur', station: 'Bellandur (demo)', city: 'Bengaluru', lat: 12.9304, lon: 77.6784, vehicleType: 'BLS', status: 'busy' },
  { id: 'BLR-17', label: 'Unit Marathahalli', station: 'Marathahalli (demo)', city: 'Bengaluru', lat: 12.9569, lon: 77.7011, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-18', label: 'Unit Whitefield', station: 'Whitefield (demo)', city: 'Bengaluru', lat: 12.9698, lon: 77.75, vehicleType: 'ALS', status: 'available' },
  { id: 'BLR-19', label: 'Unit KR Puram', station: 'KR Puram (demo)', city: 'Bengaluru', lat: 13.0076, lon: 77.6953, vehicleType: 'BLS', status: 'available' },
  { id: 'BLR-20', label: 'Unit Kengeri', station: 'Kengeri (demo)', city: 'Bengaluru', lat: 12.9081, lon: 77.4826, vehicleType: 'BLS', status: 'available' },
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
  if (dir === 'bengaluru-hosur-road') continue; // covered by the hand-placed set
  const metaFile = path.join(corridorsDir, dir, 'meta.json');
  const roadFile = path.join(corridorsDir, dir, 'road.json');
  if (!fs.existsSync(metaFile) || !fs.existsSync(roadFile)) continue;
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const road = JSON.parse(fs.readFileSync(roadFile, 'utf8'));
  const pts = road.points || [];
  if (pts.length < 2) continue;
  const short = (s) => String(s || '').replace(/ side$/i, '');
  [[0.2, 400, 'available', 'BLS', short(road.endA)], [0.55, -400, 'busy', 'ALS', meta.name || dir], [0.9, 400, 'available', 'ALS', short(road.endB)]]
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
