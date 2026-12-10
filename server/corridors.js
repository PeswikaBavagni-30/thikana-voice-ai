/**
 * Corridor registry: every road Thikana knows, and which one a caller is on.
 *
 *   data/road.json + data/landmarks.json        → the default corridor (unchanged behaviour)
 *   data/corridors/<id>/road.json + landmarks.json [+ meta.json { name, city, aliases }]
 *                                               → extra corridors (Phase 5 generates these)
 *
 * Detection order (detectCorridor):
 *   1. caller GPS within 2 km of a corridor            (most reliable)
 *   2. a corridor name / alias spoken ("ORR", "NH44", "Hosur road")
 *   3. a geocoded named place within 2 km of a corridor
 *   4. otherwise unknown → the clarifier asks, or the dispatcher picks
 *
 * The parser's travel-direction cues ("Hyderabad side") are per corridor, so callers must
 * run useCorridor(c) before parsing for that corridor.
 */
import fs from 'node:fs';
import path from 'node:path';
import { prepareDataset } from './dataLoader.js';
import { setRoadEndLabels } from './parser.js';
import { distanceMeters } from './resolver.js';

const NEAR_M = 2000;
const corridors = new Map(); // id -> dataset (+ id, name, city, aliases, bbox)
let defaultId = null;

function slug(s) {
  return String(s || 'corridor').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'corridor';
}

function bboxOf(points) {
  let [minLat, minLon, maxLat, maxLon] = [90, 180, -90, -180];
  for (const [lat, lon] of points) {
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
  }
  return { minLat, minLon, maxLat, maxLon };
}

function decorate(dataset, { id, name, city = null, aliases = [], verified = true }) {
  dataset.id = id;
  dataset.name = name || dataset.road?.name || id;
  dataset.city = city;
  dataset.aliases = [...new Set([dataset.name, dataset.road?.name, ...aliases].filter(Boolean).map((a) => a.toLowerCase()))];
  dataset.verified = verified;
  dataset.bbox = bboxOf(dataset.road?.points || []);
  if (!Array.isArray(dataset.customLandmarks)) dataset.customLandmarks = [];
  return dataset;
}

/** Registers the already-loaded default dataset and any extra corridors on disk. */
export function initCorridors(defaultDataset, dataDir) {
  corridors.clear();
  const def = decorate(defaultDataset, {
    id: slug(defaultDataset.road?.name || 'default'),
    name: defaultDataset.road?.name,
    city: 'Hyderabad',
    aliases: ['flyover', 'manmohan singh flyover', 'pvnr', 'bengaluru highway', 'airport road'],
  });
  corridors.set(def.id, def);
  defaultId = def.id;

  const dir = path.join(dataDir, 'corridors');
  // Tests set THIKANA_IGNORE_CORRIDORS to the repo's data/corridors so seeded cities don't change unit results.
  const ignored = process.env.THIKANA_IGNORE_CORRIDORS && path.resolve(process.env.THIKANA_IGNORE_CORRIDORS) === path.resolve(dir);
  if (!ignored && fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) loadCorridorDir(path.join(dir, entry.name), entry.name);
    }
  }
  useCorridor(def);
  return listCorridors();
}

/** Loads (or reloads) one corridor folder. Returns the dataset or null. */
export function loadCorridorDir(folder, idHint) {
  try {
    const road = JSON.parse(fs.readFileSync(path.join(folder, 'road.json'), 'utf8'));
    const landmarks = JSON.parse(fs.readFileSync(path.join(folder, 'landmarks.json'), 'utf8'));
    const metaPath = path.join(folder, 'meta.json');
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
    if (!Array.isArray(road?.points) || road.points.length < 2) return null;
    const ds = prepareDataset({ source: meta.source || 'osm', road, landmarks: Array.isArray(landmarks) ? landmarks : [] }, { log: false });
    const id = slug(meta.id || idHint || road.name);
    decorate(ds, { id, name: meta.name || road.name, city: meta.city, aliases: meta.aliases || [], verified: meta.verified !== false });
    corridors.set(id, ds);
    // prepareDataset set the parser's labels to this corridor: restore the default.
    if (defaultId && corridors.get(defaultId)) useCorridor(corridors.get(defaultId));
    return ds;
  } catch (e) {
    console.error(`[thikana-corridors] skipped ${folder}: ${e.message}`);
    return null;
  }
}

export function getCorridor(id) {
  return (id && corridors.get(id)) || corridors.get(defaultId) || null;
}

export function defaultCorridor() {
  return corridors.get(defaultId) || null;
}

export function allCorridors() {
  return [...corridors.values()];
}

export function listCorridors() {
  return allCorridors().map((c) => ({
    id: c.id, name: c.name, city: c.city, verified: c.verified, isDefault: c.id === defaultId,
    endA: c.road?.endA, endB: c.road?.endB, landmarks: c.landmarks?.length || 0, bbox: c.bbox,
  }));
}

/** Points the parser's direction cues at this corridor's road ends. */
export function useCorridor(c) {
  if (c?.road) setRoadEndLabels({ endA: c.road.endA, endB: c.road.endB });
  return c;
}

/** Shortest distance (m) from a point to a corridor's road line (vertex approximation). */
export function distanceToCorridor(c, p) {
  if (!c?.road?.points?.length || !p) return Infinity;
  const b = c.bbox;
  // Cheap reject: far outside the bounding box (≈ 0.05° ≈ 5 km).
  if (p.lat < b.minLat - 0.05 || p.lat > b.maxLat + 0.05 || p.lon < b.minLon - 0.05 || p.lon > b.maxLon + 0.05) return Infinity;
  let best = Infinity;
  for (const [lat, lon] of c.road.points) best = Math.min(best, distanceMeters({ lat, lon }, p));
  return best;
}

export function nearestCorridor(p) {
  let best = null;
  for (const c of corridors.values()) {
    const d = distanceToCorridor(c, p);
    if (d < NEAR_M && (!best || d < best.distance)) best = { corridor: c, distance: Math.round(d) };
  }
  return best;
}

function mentionedCorridor(text) {
  const t = String(text || '').toLowerCase();
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const word = (a) => new RegExp(`(^|[^a-z0-9])${esc(a)}($|[^a-z0-9])`).test(t); // "orr" not inside "sorry"
  let best = null;
  for (const c of corridors.values()) {
    const ends = [c.road?.endA, c.road?.endB].filter(Boolean).map((l) => l.toLowerCase());
    // Road names score 3; an alias that is only an end town ("shamshabad") scores 1, and so does
    // a direction label, so "flyover … Shamshabad side" stays on the flyover, not on ORR.
    let score = 0;
    let alias = null;
    for (const a of c.aliases) {
      if (a.length < 3 || !word(a)) continue;
      score += ends.some((e) => e.includes(a)) ? 1 : 3;
      if (!alias || a.length > alias.length) alias = a;
    }
    if (!alias) continue;
    score += ends.filter((e) => t.includes(e)).length;
    if (!best || score > best.score || (score === best.score && alias.length > best.alias.length)) best = { corridor: c, alias, score };
  }
  return best;
}

/**
 * @param {{ gps?: {lat,lon}, text?: string, places?: Array<{lat,lon,name}> }} input
 * @returns {{ corridor: object|null, method: 'gps'|'named_road'|'place'|'only'|null, detail: string|null }}
 */
export function detectCorridor({ gps = null, text = '', places = [] } = {}) {
  if (gps && Number.isFinite(gps.lat)) {
    const hit = nearestCorridor(gps);
    if (hit) return { corridor: hit.corridor, method: 'gps', detail: `caller GPS ${hit.distance} m from ${hit.corridor.name}` };
  }
  const named = mentionedCorridor(text);
  // A town name that is only a road END ("Shamshabad") is a weak clue: if the caller named an
  // exact place that lies on one other corridor ("Shamshabad bus stop" on the flyover), the place wins.
  if (named && named.score <= 1) {
    const exact = places.filter((p) => (p.score ?? 0) >= 0.99);
    const exactIds = new Set(exact.map((p) => nearestCorridor(p)?.corridor?.id).filter(Boolean));
    if (exactIds.size === 1 && !exactIds.has(named.corridor.id) && distanceToCorridor(named.corridor, exact[0]) > 1000) {
      const hit = nearestCorridor(exact[0]);
      return { corridor: hit.corridor, method: 'place', detail: `${exact[0].name} is ${hit.distance} m from ${hit.corridor.name}` };
    }
  }
  // A travel-direction label is a road clue too: "Hyderabad side" belongs to the flyover.
  const t = String(text || '').toLowerCase();
  // "Kempegowda Airport side" (the label itself) is a strong clue; "towards Kempegowda Airport"
  // is weaker: a named place on one road wins over it (Wipro Gate … towards Bengaluru = Hosur Road).
  const byEnd = allCorridors().filter((c) => [c.road?.endA, c.road?.endB].some((l) => l && t.includes(l.toLowerCase())));
  const towards = (l) => t.includes(`towards ${l.toLowerCase().replace(/\s+side$/, '')}`);
  const byTowards = allCorridors().filter((c) => [c.road?.endA, c.road?.endB].some((l) => l && towards(l)));
  // "Shamshabad bus stop … towards Bengaluru": a weak town name loses to a clear direction.
  const dirRoads = byEnd.length ? byEnd : byTowards;
  if (named && named.score <= 1 && dirRoads.length === 1 && dirRoads[0].id !== named.corridor.id) {
    return { corridor: dirRoads[0], method: 'direction_label', detail: "caller used this road's direction words" };
  }
  if (named) return { corridor: named.corridor, method: 'named_road', detail: `caller said "${named.alias}"` };
  if (byEnd.length === 1) return { corridor: byEnd[0], method: 'direction_label', detail: "caller used this road's direction words" };
  // "towards Koyambedu" plus a place that is also on that road: the direction settles the road.
  if (byTowards.length === 1 && (!places.length || places.some((p) => nearestCorridor(p)?.corridor?.id === byTowards[0].id))) {
    return { corridor: byTowards[0], method: 'direction_label', detail: "caller used this road's direction words" };
  }
  // Use a named place only if its best matches all lie on ONE corridor ("Narayana" exists in
  // many cities: then the corridor stays unknown and the dispatcher sees every match).
  const top = places.filter((p) => (p.score ?? 0) >= (places[0]?.score ?? 0));
  const hits = top.map((p) => ({ p, hit: nearestCorridor(p) })).filter((x) => x.hit);
  const ids = new Set(hits.map((x) => x.hit.corridor.id));
  if (hits.length && ids.size === 1) {
    const { p, hit } = hits[0];
    return { corridor: hit.corridor, method: 'place', detail: `${p.name} is ${hit.distance} m from ${hit.corridor.name}` };
  }
  // The caller named a real place that is not near ANY loaded corridor (e.g. "Silk Board" with
  // only Hyderabad loaded): do not assume a corridor; the named place leads.
  if (byTowards.length === 1) return { corridor: byTowards[0], method: 'direction_label', detail: "caller used this road's direction words" };
  if (places.length) return { corridor: null, method: null, detail: 'named place is off every loaded corridor' };
  if (corridors.size === 1) return { corridor: defaultCorridor(), method: 'only', detail: 'only one corridor loaded' };
  return { corridor: null, method: null, detail: null };
}

export function corridorAt(p) {
  return nearestCorridor(p)?.corridor || null;
}
