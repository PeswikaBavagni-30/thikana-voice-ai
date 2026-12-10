/**
 * Corridor generator: builds a new corridor for ANY Indian road from two end points.
 *
 *   1. Ends     {lat,lon} or a place name ("Silk Board", "Electronic City"), geocoded via Nominatim
 *   2. Road     OSRM driving route between the ends (ordered, snapped to the real highway);
 *               falls back to Overpass road ways by ref/name (scripts/fetch_osm.js) if OSRM fails
 *   3. Landmarks one Overpass query around the route, reusing fetch_osm.js classification
 *               (petrol pumps, schools, temples, hospitals, bus stops, junctions, named landmarks)
 *   4. Save     data/corridors/<id>/{road,landmarks,meta}.json, then hot-load into the registry
 *
 * Generated corridors are marked verified:false until an admin reviews them on the map.
 * Public services used: OSRM demo server, Overpass, Nominatim. Light use only; for production
 * run your own OSRM/Overpass. Max route length 80 km to keep Overpass queries small.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildOverpassQuery, queryOverpass, transformOverpassResponse } from '../scripts/fetch_osm.js';
import { audit, bus } from './events.js';
import { loadCorridorDir } from './corridors.js';
import { distanceMeters } from './resolver.js';

const MAX_ROUTE_M = 80_000;
const KEEP_WITHIN_M = 1500; // landmarks further than this from the road are dropped
const MIN_SPACING_M = 40; // road point thinning
const jobs = new Map(); // jobId -> job

function slug(s) {
  return String(s || 'corridor').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'corridor';
}

async function resolveEnd(end, env) {
  if (end && Number.isFinite(Number(end.lat)) && Number.isFinite(Number(end.lon))) {
    return { lat: Number(end.lat), lon: Number(end.lon), label: end.label || null };
  }
  const q = String(end?.place || end || '').trim();
  if (!q) throw new Error('Each end needs lat/lon or a place name.');
  const u = new URL(env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search');
  u.searchParams.set('q', q);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('countrycodes', 'in');
  u.searchParams.set('limit', '1');
  const res = await fetch(u, { headers: { 'User-Agent': 'Thikana-prototype/0.3 (corridor generator)' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status} for "${q}"`);
  const [hit] = await res.json();
  if (!hit) throw new Error(`Could not find "${q}" in India.`);
  await new Promise((r) => setTimeout(r, 1100)); // Nominatim: max 1 request/s
  return { lat: Number(hit.lat), lon: Number(hit.lon), label: q };
}

async function osrmRoute(a, b, env) {
  const base = env.OSRM_URL || 'https://router.project-osrm.org';
  const u = `${base}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  const res = await fetch(u, { headers: { 'User-Agent': 'Thikana-prototype/0.3' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const data = await res.json();
  const route = data?.routes?.[0];
  if (!route?.geometry?.coordinates?.length) throw new Error('OSRM found no route');
  return { points: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]), meters: route.distance };
}

/** Drops points closer than MIN_SPACING_M to the previous kept point (keeps both ends). */
export function thin(points, spacing = MIN_SPACING_M) {
  if (points.length <= 2) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i += 1) {
    const last = out[out.length - 1];
    if (distanceMeters({ lat: last[0], lon: last[1] }, { lat: points[i][0], lon: points[i][1] }) >= spacing) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out.map(([lat, lon]) => [Number(lat.toFixed(6)), Number(lon.toFixed(6))]);
}

function bboxAround(points, pad = 0.012) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [lat, lon] of points) { s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); e = Math.max(e, lon); }
  return { south: s - pad, west: w - pad, north: n + pad, east: e + pad };
}

function nearestRoadDistance(points, p) {
  let best = Infinity;
  for (const [lat, lon] of points) best = Math.min(best, distanceMeters({ lat, lon }, p));
  return best;
}

/**
 * Builds and saves a corridor. Long-running (OSRM + Overpass): call through startCorridorJob.
 * @param {{ name: string, city?: string, from, to, ref?: string, aliases?: string[], endALabel?: string, endBLabel?: string }} spec
 */
export async function generateCorridor(spec, { dataDir, env = process.env, progress = () => {}, overpass = queryOverpass } = {}) {
  const name = String(spec.name || '').trim();
  if (!name) throw new Error('A corridor name is required.');
  progress('Finding the two ends…');
  const a = await resolveEnd(spec.from, env);
  const b = await resolveEnd(spec.to, env);
  const direct = distanceMeters(a, b);
  if (direct > MAX_ROUTE_M) throw new Error(`Ends are ${Math.round(direct / 1000)} km apart; keep a corridor under ${MAX_ROUTE_M / 1000} km.`);

  progress('Tracing the road (OSRM)…');
  let points = null;
  let roadSource = 'osrm';
  try {
    const r = await osrmRoute(a, b, env);
    if (r.meters > MAX_ROUTE_M * 1.3) throw new Error(`route is ${Math.round(r.meters / 1000)} km`);
    points = thin(r.points);
  } catch (e) {
    progress(`OSRM failed (${e.message}); trying OpenStreetMap road ways…`);
    roadSource = 'overpass';
  }

  const box = bboxAround(points || [[a.lat, a.lon], [b.lat, b.lon]]);
  progress('Fetching landmarks (Overpass)…');
  const query = buildOverpassQuery({ ...box, ref: points ? null : (spec.ref || name), name: null });
  const osm = await overpass(query);
  const { landmarks: raw, road: overpassRoad } = transformOverpassResponse(osm, spec.ref || name);
  if (!points) {
    if (!overpassRoad?.points?.length || overpassRoad.points.length < 2) throw new Error('Could not trace the road from OSRM or OpenStreetMap.');
    points = thin(overpassRoad.points);
  }

  const landmarks = raw.filter((lm) => nearestRoadDistance(points, lm) <= KEEP_WITHIN_M);
  if (!landmarks.length) throw new Error('No landmarks found along this road; try a busier stretch.');

  const id = slug(spec.id || `${spec.city || ''} ${name}`);
  const road = {
    name,
    endA: spec.endALabel || `${a.label || 'Start'} side`,
    endB: spec.endBLabel || `${b.label || 'End'} side`,
    points,
    source: roadSource,
    retrievedAt: new Date().toISOString(),
  };
  const meta = {
    id, name, city: spec.city || null, aliases: (spec.aliases || []).map(String),
    source: 'osm', verified: false, generatedAt: road.retrievedAt,
    from: { lat: a.lat, lon: a.lon, label: a.label }, to: { lat: b.lat, lon: b.lon, label: b.label },
  };

  progress(`Saving ${landmarks.length} landmarks…`);
  const dir = path.join(dataDir, 'corridors', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'road.json'), JSON.stringify(road, null, 1));
  fs.writeFileSync(path.join(dir, 'landmarks.json'), JSON.stringify(landmarks, null, 1));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  const ds = loadCorridorDir(dir, id);
  if (!ds) throw new Error('Saved corridor failed to load.');
  return { id, name, city: meta.city, landmarks: landmarks.length, roadPoints: points.length, roadSource };
}

/** Runs generation in the background; progress is pushed on the event bus ('corridorJob'). */
export function startCorridorJob(spec, opts) {
  const job = { id: `CJ-${crypto.randomBytes(3).toString('hex')}`, spec, status: 'running', steps: [], result: null, error: null, startedAt: Date.now() };
  jobs.set(job.id, job);
  const emit = () => bus.emit('corridorJob', { ...job });
  const progress = (msg) => { job.steps.push({ at: Date.now(), msg }); emit(); };
  generateCorridor(spec, { ...opts, progress })
    .then((result) => {
      Object.assign(job, { status: 'done', result, finishedAt: Date.now() });
      audit('corridor.generated', { entity: 'corridor', entityId: result.id, actor: opts?.actor || 'admin', data: result });
      emit();
    })
    .catch((e) => {
      Object.assign(job, { status: 'failed', error: e.message, finishedAt: Date.now() });
      emit();
    });
  emit();
  return job;
}

export function getCorridorJob(id) {
  return jobs.get(id) || null;
}

export function listCorridorJobs() {
  return [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 20);
}

/** Marks a generated corridor as reviewed (meta.json verified:true) and reloads it. */
export function setCorridorVerified(dataDir, id, verified = true) {
  const dir = path.join(dataDir, 'corridors', id);
  const metaPath = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaPath)) return null;
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  meta.verified = Boolean(verified);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return loadCorridorDir(dir, id);
}
