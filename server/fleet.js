/**
 * Ambulance recommendation: after the dispatcher confirms the incident pin, compare the
 * available units by ROAD ETA (not straight-line distance) and recommend the best one.
 *
 * Steps (recommendAmbulances):
 *   1. Incident coordinates: the server's confirmed record for a phone call, else the pin.
 *   2. Units with a known position within SEARCH_RADIUS_M (straight line, only a pre-filter).
 *   3. Exclude units that are busy, off duty or already on a job (listed with the reason).
 *   4. Road ETA for each remaining unit:
 *        ROUTER=osrm  → OSRM table service over the OpenStreetMap road network
 *                       (one-way carriageways and divided roads are respected).
 *        ROUTER=local → offline estimate: along the known corridor road when both are near it,
 *                       plus a U-turn detour when the unit is on the far side of a divided road
 *                       (ahead of the incident in its direction of traffic); else straight × 1.4.
 *        ROUTER=auto  → OSRM, falling back to local if it fails or times out (default).
 *   5. Rank by ETA; a critical call adds a small penalty for BLS units (ALS preferred).
 *   6. Return the recommendation, the alternatives and the excluded units.
 *
 * Only coordinates are sent to the router (ambulance positions and the incident pin): no
 * caller details. Demo units and statuses are fictional (data/fleet.json).
 */
import { allCorridors } from './corridors.js';
import { createJob, listUnits, setUnitStatus, UNIT_STATUSES, UNITS } from './dispatch.js';
import { getCall } from './telephony.js';

export const SEARCH_RADIUS_M = 30000;
const MAX_ROUTED = 10; // nearest units (straight line) sent to the router
const LOCAL_SPEED_MS = 30 / 3.6; // assumed city ambulance average without live traffic
const DETOUR = 1.4; // straight line → road distance when no road line is known
const ON_ROAD_M = 400;
const UTURN_EXTRA_M = 1500;
const BEARING_NEAR_M = 2000; // use a road's heading for incidents up to this far from its line // assumed: drive on to the next median opening and come back
const BLS_PENALTY_S = 180; // critical call: a BLS unit must be 3 min faster to beat an ALS unit

const rad = (d) => (d * Math.PI) / 180;
function haversine(a, b) {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

let defaultRoad = null;
/** The default dataset's road (the corridor list may exclude it). */
export function setFleetRoad(road) {
  defaultRoad = road?.points?.length > 1 ? road : null;
}

function roads() {
  const list = allCorridors().map((c) => c.road).filter((r) => r?.points?.length > 1);
  if (defaultRoad && !list.includes(defaultRoad)) list.push(defaultRoad);
  return list;
}

const cumCache = new WeakMap();
function cumulative(road) {
  let c = cumCache.get(road);
  if (!c) {
    c = [0];
    for (let i = 1; i < road.points.length; i += 1) c.push(c[i - 1] + haversine(road.points[i - 1], road.points[i]));
    cumCache.set(road, c);
  }
  return c;
}

/** Nearest point on the road line: { index, along (m from endA), dist (m) }. */
function project(road, p) {
  const pts = road.points;
  const cum = cumulative(road);
  let best = { index: 0, along: 0, dist: Infinity };
  for (let i = 1; i < pts.length; i += 1) {
    const [a, b] = [pts[i - 1], pts[i]];
    const kx = Math.cos(rad(a[0]));
    const ax = (b[1] - a[1]) * kx;
    const ay = b[0] - a[0];
    const px = (p[1] - a[1]) * kx;
    const py = p[0] - a[0];
    const L2 = ax * ax + ay * ay || 1e-12;
    const t = Math.max(0, Math.min(1, (px * ax + py * ay) / L2));
    const q = [a[0] + ay * t, a[1] + (b[1] - a[1]) * t];
    const d = haversine(p, q);
    if (d < best.dist) best = { index: i, along: cum[i - 1] + (cum[i] - cum[i - 1]) * t, dist: d, point: q };
  }
  return best;
}

/** Which way traffic flows at the incident: +1 (towards endB), -1 (towards endA), 0 unknown. */
function trafficSense(road, direction) {
  const d = String(direction || '').toLowerCase().trim();
  if (!d) return 0;
  if (d === String(road.endB || '').toLowerCase()) return 1;
  if (d === String(road.endA || '').toLowerCase()) return -1;
  return 0;
}

/**
 * Offline road estimate from a unit to the incident.
 * @returns {{ meters, seconds, viaRoad, uTurn, path }}
 */
export function localRoute(from, to, direction = null) {
  const a = [from.lat, from.lon];
  const b = [to.lat, to.lon];
  const straight = haversine(a, b);
  let best = { meters: Math.round(straight * DETOUR), viaRoad: false, uTurn: false, path: [a, b] };
  for (const road of roads()) {
    const pb = project(road, b);
    if (pb.dist > ON_ROAD_M) continue;
    const pa = project(road, a);
    if (pa.dist > 5000) continue;
    const sense = trafficSense(road, direction);
    // On the incident's carriageway traffic moves in `sense`: a unit that joins the road ahead
    // of the incident (downstream) has to cross over at a median opening and come back.
    const ahead = sense !== 0 && Math.sign(pa.along - pb.along) === sense && Math.abs(pa.along - pb.along) > 150;
    const meters = pa.dist * DETOUR + Math.abs(pa.along - pb.along) + pb.dist + (ahead ? UTURN_EXTRA_M : 0);
    // Both on this road: the road estimate stands even if a straight-line guess is shorter
    // (a divided road cannot be crossed anywhere). Off-road units take the shorter estimate.
    const bothOn = pa.dist <= ON_ROAD_M;
    if ((bothOn && !best.onRoad) || (meters < best.meters && (bothOn || !best.onRoad))) {
      const [lo, hi] = pa.index <= pb.index ? [pa.index, pb.index] : [pb.index, pa.index];
      let mid = road.points.slice(lo, hi);
      if (pa.index > pb.index) mid = mid.reverse();
      best = { meters: Math.round(meters), viaRoad: true, onRoad: bothOn, uTurn: ahead, path: [a, pa.point, ...mid, pb.point, b], road: road.name || null };
    }
  }
  return { ...best, seconds: Math.round(best.meters / LOCAL_SPEED_MS) };
}

/**
 * Compass bearing of traffic at the incident (degrees), when the incident is on a known road
 * and the travel direction is known. Lets the router snap to the right carriageway.
 */
export function incidentBearing(to, direction) {
  if (!direction) return null;
  for (const road of roads()) {
    const pr = project(road, [to.lat, to.lon]);
    // The road keeps its heading for a while past the mapped line (a toll just past the end).
    if (pr.dist > BEARING_NEAR_M) continue;
    const sense = trafficSense(road, direction);
    if (!sense) continue;
    const [a, b] = [road.points[pr.index - 1], road.points[pr.index]];
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    const deg = (Math.atan2(y, x) * 180) / Math.PI;
    return Math.round((deg + (sense > 0 ? 0 : 180) + 360) % 360);
  }
  return null;
}

function routerMode() {
  const m = String(process.env.ROUTER || 'auto').toLowerCase();
  return ['osrm', 'local', 'auto'].includes(m) ? m : 'auto';
}

async function fetchJson(url, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'thikana-prototype/1.0' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** OSRM: road ETA from every unit to the incident (one table request) + the best route line. */
async function osrmRoutes(units, to, bearing = null) {
  const base = String(process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
  const coords = [...units.map((u) => `${u.position.lon},${u.position.lat}`), `${to.lon},${to.lat}`].join(';');
  const sources = units.map((_, i) => i).join(';');
  // Arrive on the carriageway whose traffic flows the way the caller said.
  const bearings = bearing == null ? '' : `&bearings=${units.map(() => '').join(';')};${bearing},60`;
  const table = await fetchJson(
    `${base}/table/v1/driving/${coords}?sources=${sources}&destinations=${units.length}&annotations=duration,distance${bearings}`, 6000
  );
  if (table.code !== 'Ok') throw new Error(table.message || table.code || 'OSRM error');
  return units.map((_, i) => {
    const s = table.durations?.[i]?.[0];
    const m = table.distances?.[i]?.[0];
    return Number.isFinite(s) && Number.isFinite(m) ? { seconds: Math.round(s), meters: Math.round(m), viaRoad: true, uTurn: false } : null;
  });
}

async function osrmPath(from, to, bearing = null) {
  try {
    const base = String(process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
    const b = bearing == null ? '' : `&bearings=;${bearing},60`;
    const r = await fetchJson(`${base}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=simplified&geometries=geojson${b}`, 6000);
    return r.routes?.[0]?.geometry?.coordinates?.map(([lon, lat]) => [lat, lon]) || null;
  } catch {
    return null;
  }
}

const STATUS_REASON = { busy: 'Busy on another case', off_duty: 'Off duty', on_job: 'Already assigned to a job' };

/**
 * @param {{ lat, lon, name? }} incident confirmed incident point
 * @param {{ direction?: string, critical?: boolean }} opts
 */
export async function recommendAmbulances(incident, { direction = null, critical = false } = {}) {
  const to = { lat: Number(incident.lat), lon: Number(incident.lon) };
  const near = listUnits()
    .filter((u) => u.position && Number.isFinite(u.position.lat))
    .map((u) => ({ ...u, straightMeters: Math.round(haversine([u.position.lat, u.position.lon], [to.lat, to.lon])) }))
    .filter((u) => u.straightMeters <= SEARCH_RADIUS_M)
    .sort((a, b) => a.straightMeters - b.straightMeters);

  const excluded = near.filter((u) => !u.available).map((u) => ({
    id: u.id, label: u.label, station: u.base || '', vehicleType: u.vehicleType, status: u.status,
    straightMeters: u.straightMeters, reason: STATUS_REASON[u.status] || u.status, position: u.position,
  }));
  const pool = near.filter((u) => u.available).slice(0, MAX_ROUTED);

  const bearing = incidentBearing(to, direction);
  const mode = routerMode();
  let router = 'local';
  let note = 'Offline road estimate along the known road line (assumed 30 km/h, no live traffic).';
  let routed = null;
  if (pool.length && mode !== 'local') {
    try {
      routed = await osrmRoutes(pool, to, bearing);
      router = 'osrm';
      note = 'Road ETA from OpenStreetMap routing (OSRM). Free-flow times, no live traffic.';
    } catch (e) {
      if (mode === 'osrm') note = `Road router unavailable (${e.message}); using the offline estimate.`;
      routed = null;
    }
  }

  const candidates = pool.map((u, i) => {
    const local = localRoute(u.position, to, direction);
    const r = routed?.[i] || local;
    const penalty = critical && u.vehicleType !== 'ALS' ? BLS_PENALTY_S : 0;
    return {
      id: u.id, label: u.label, station: u.base || '', vehicleType: u.vehicleType, status: u.status,
      position: u.position, straightMeters: u.straightMeters,
      etaSeconds: r.seconds, distanceMeters: r.meters, viaRoad: r.viaRoad,
      uTurn: routed?.[i] ? false : local.uTurn,
      router: routed?.[i] ? 'osrm' : 'local',
      score: r.seconds + penalty,
      path: routed?.[i] ? null : local.path,
    };
  }).sort((a, b) => a.score - b.score);

  candidates.forEach((c, i) => {
    c.rank = i + 1;
    const why = [];
    const best = candidates[0];
    const dMin = Math.round((c.etaSeconds - best.etaSeconds) / 60);
    if (i === 0) why.push(critical && c.vehicleType === 'ALS' ? 'Best road ETA for an ALS unit' : 'Shortest road ETA among available units');
    else if (c.etaSeconds <= best.etaSeconds) why.push(`Similar road ETA, but ${c.vehicleType}: ALS preferred for a critical call`);
    else why.push(`+${Math.max(1, dMin)} min by road`);
    if (c.uTurn) why.push('on the other carriageway: U-turn needed');
    if (c.straightMeters < 3000 && c.distanceMeters > 4 * c.straightMeters) {
      c.longDetour = true;
      why.push(`${(c.distanceMeters / 1000).toFixed(1)} km by road for ${(c.straightMeters / 1000).toFixed(1)} km away: check if the pin is on a flyover or the far carriageway`);
    }
    if (i > 0 && c.straightMeters < best.straightMeters && c.etaSeconds > best.etaSeconds) why.push('closer in a straight line, but slower by road');
    if (i > 0 && critical && c.vehicleType !== 'ALS' && c.etaSeconds > best.etaSeconds) why.push('BLS unit');
    c.reason = why.join(' · ');
  });

  const best = candidates[0] || null;
  if (best && router === 'osrm') best.path = await osrmPath(best.position, to, bearing);

  return {
    incident: { lat: to.lat, lon: to.lon, name: incident.name || null },
    router,
    note: bearing == null ? `${note} Travel direction not known: the router may pick either carriageway.` : `${note} Arrival on the carriageway going ${direction}.`,
    direction: direction || null,
    demo: true,
    disclaimer: 'Demo fleet: vehicle locations, statuses and ETAs are fictional, not live ambulance information.',
    searchRadiusMeters: SEARCH_RADIUS_M,
    recommended: best ? best.id : null,
    candidates,
    excluded,
  };
}

function incidentFrom(body = {}) {
  if (body.callId) {
    const call = getCall(String(body.callId));
    if (call?.confirmed) return { incident: call.confirmed, direction: call.confirmed.direction || body.direction, critical: Boolean(call.urgent) };
  }
  const d = body.destination || body.incident || body;
  const lat = Number(d?.lat);
  const lon = Number(d?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { incident: { lat, lon, name: d.name || null }, direction: body.direction || null, critical: Boolean(body.critical ?? body.urgent) };
}

export function registerFleetRoutes(app, { dispatcherOnly, anyStaff, dataset = null }) {
  setFleetRoad(dataset?.road);
  app.get('/api/ambulances', anyStaff, (_req, res) => res.json({ units: listUnits(), statuses: UNIT_STATUSES }));

  app.get('/api/ambulances/nearby', dispatcherOnly, async (req, res) => {
    const inc = incidentFrom({ lat: req.query.lat, lon: req.query.lon, direction: req.query.direction });
    if (!inc) return res.status(400).json({ error: 'lat and lon are required.' });
    return res.json(await recommendAmbulances(inc.incident, inc));
  });

  app.post('/api/ambulances/recommend', dispatcherOnly, async (req, res) => {
    const inc = incidentFrom(req.body || {});
    if (!inc) return res.status(400).json({ error: 'A confirmed incident (callId) or destination lat/lon is required.' });
    return res.json(await recommendAmbulances(inc.incident, inc));
  });

  // Same rules as POST /api/dispatch/jobs: only a confirmed location, one job per unit.
  app.post('/api/ambulances/assign', dispatcherOnly, (req, res) => {
    const r = createJob(req.body || {}, dataset, req.user?.name || 'dispatcher');
    if (r.error) return res.status(r.code).json({ error: r.error });
    return res.status(201).json(r);
  });

  app.patch('/api/ambulances/:id/status', anyStaff, (req, res) => {
    const id = req.params.id;
    if (req.user?.role === 'driver' && req.user.unitId !== id) {
      return res.status(403).json({ error: `Logged in as ${req.user.unitId}, not ${id}.` });
    }
    const r = setUnitStatus(id, String(req.body?.status || ''), req.user?.name || 'dispatcher');
    return r.error ? res.status(r.code).json({ error: r.error }) : res.json(r);
  });
}

export { UNITS };
