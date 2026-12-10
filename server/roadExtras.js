/**
 * Road-specific extra questions. After the 8 fixed call steps reach the direction, the agent
 * looks at the road around the pin and may ask up to two more questions, by priority:
 *   1. level     — on the flyover / on the road below (or inside the underpass / above)
 *   2. toll      — before the toll booths / after crossing them
 *   3. junction  — which road the vehicles were on before the junction
 * Data: data/road-features.json (npm run make-road-features).
 *
 *   POST /api/road-extras { lat, lon } → { extras: [{ id, type, name, arms? }] }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/road-features.json');
export const MAX_EXTRAS = 2;
const PRIORITY = { flyover: 1, underpass: 1, toll: 2, junction: 3 };

let features = null;
function load() {
  if (features) return features;
  try {
    features = JSON.parse(fs.readFileSync(FILE, 'utf8')).features || [];
  } catch (_e) {
    features = [];
  }
  return features;
}
export function setRoadFeatures(list) { features = list; } // tests

function meters(a, b) {
  const k = Math.PI / 180;
  const dy = (a.lat - b.lat) * 111320;
  const dx = (a.lon - b.lon) * 111320 * Math.cos(a.lat * k);
  return Math.hypot(dx, dy);
}

/** The road situations around a point: one per kind, nearest first, by priority, at most 2. */
export function roadExtrasAt(point) {
  if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) return [];
  const best = new Map(); // question kind -> nearest feature
  for (const f of load()) {
    const d = meters(point, f);
    if (d > (f.radius || 200)) continue;
    const kind = f.type === 'underpass' ? 'flyover' : f.type; // one "level" question
    const cur = best.get(kind);
    if (!cur || d < cur.d) best.set(kind, { ...f, d });
  }
  return [...best.values()]
    .sort((a, b) => (PRIORITY[a.type] || 9) - (PRIORITY[b.type] || 9) || a.d - b.d)
    .slice(0, MAX_EXTRAS)
    .map(({ id, type, name, arms }) => ({ id, type, name, ...(arms ? { arms } : {}) }));
}

export function registerRoadExtrasRoutes(app) {
  app.post('/api/road-extras', (req, res) => {
    const lat = Number(req.body?.lat);
    const lon = Number(req.body?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ error: 'lat and lon required' });
    return res.json({ extras: roadExtrasAt({ lat, lon }) });
  });
}
