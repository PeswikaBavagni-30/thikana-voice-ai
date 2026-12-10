/**
 * Builds data/road-features.json: road situations that change which extra questions the
 * agent asks (flyover / road below, toll before / after, which road into a junction).
 *
 * Sources (offline): the Bengaluru gazetteer (named flyovers, toll plazas, signals) and the
 * corridor landmarks (junctions), plus a few hand-placed demo features (approximate
 * positions) such as the Hosur Road elevated expressway. Run: npm run make-road-features
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const features = [];
const add = (f) => features.push({ ...f, lat: +Number(f.lat).toFixed(6), lon: +Number(f.lon).toFixed(6) });

// Hand-placed (approximate): the Hosur Road elevated expressway runs above Hosur Road from
// Silk Board to Electronic City; the road below is the old Hosur Road / service road.
const elevated = [
  [12.9170, 77.6230], [12.9096, 77.6272], [12.9010, 77.6320], [12.8890, 77.6390], [12.8790, 77.6450],
  [12.8730, 77.6510], [12.8640, 77.6570], [12.8540, 77.6630], [12.8462, 77.6717], [12.8419, 77.6755],
];
elevated.forEach(([lat, lon], i) => add({ id: `blr-elevated-${i}`, type: 'flyover', name: 'Hosur Road elevated expressway', lat, lon, radius: 450 }));
add({ id: 'blr-ecity-toll-n', type: 'toll', name: 'Electronic City toll booths', lat: 12.8462, lon: 77.6717, radius: 500 });
add({ id: 'blr-ecity-toll-s', type: 'toll', name: 'Electronic City toll booths', lat: 12.8419, lon: 77.6755, radius: 500 });
add({
  id: 'blr-silk-board', type: 'junction', name: 'Silk Board junction', lat: 12.9170, lon: 77.6235, radius: 350,
  arms: ['Hosur Road from Electronic City', 'Outer Ring Road from BTM Layout', 'Outer Ring Road from HSR / Marathahalli', 'Hosur Road from Madiwala'],
});

// Gazetteer: named flyovers, underpasses, toll plazas, signals.
const gz = path.join(root, 'data', 'gazetteer', 'bengaluru.json');
if (fs.existsSync(gz)) {
  const seen = new Set();
  for (const p of JSON.parse(fs.readFileSync(gz, 'utf8'))) {
    const key = `${p.name}|${p.lat.toFixed(3)}|${p.lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (/\bflyover\b/i.test(p.name)) add({ id: `gz-fly-${features.length}`, type: 'flyover', name: p.name, lat: p.lat, lon: p.lon, radius: 300 });
    else if (/\bunderpass\b/i.test(p.name)) add({ id: `gz-under-${features.length}`, type: 'underpass', name: p.name, lat: p.lat, lon: p.lon, radius: 200 });
    else if (p.type === 'toll' || /\btoll (plaza|gate|booth)/i.test(p.name)) add({ id: `gz-toll-${features.length}`, type: 'toll', name: p.name, lat: p.lat, lon: p.lon, radius: 300 });
    else if (p.type === 'motorway_junction' || p.type === 'traffic_signals') add({ id: `gz-jn-${features.length}`, type: 'junction', name: p.name, lat: p.lat, lon: p.lon, radius: 150 });
  }
}

// Corridor landmarks: named junctions and circles on every seeded road.
const corridorsDir = path.join(root, 'data', 'corridors');
for (const dir of fs.readdirSync(corridorsDir)) {
  const f = path.join(corridorsDir, dir, 'landmarks.json');
  if (!fs.existsSync(f)) continue;
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const l of j.landmarks || j) {
    if (l.type === 'junction' && l.name && !/^unnamed/i.test(l.name)) add({ id: `jn-${dir}-${l.id}`, type: 'junction', name: l.name, lat: l.lat, lon: l.lon, radius: 150 });
    else if (/\btoll\b/i.test(l.name || '')) add({ id: `toll-${dir}-${l.id}`, type: 'toll', name: l.name, lat: l.lat, lon: l.lon, radius: 300 });
  }
}

const out = { note: 'Road situations for the agent\'s extra questions. Hand-placed entries are approximate.', generated: new Date().toISOString().slice(0, 10), features };
fs.writeFileSync(path.join(root, 'data', 'road-features.json'), `${JSON.stringify(out)}\n`);
const count = features.reduce((m, f) => ({ ...m, [f.type]: (m[f.type] || 0) + 1 }), {});
console.log(`[road-features] wrote ${features.length} features`, count);
