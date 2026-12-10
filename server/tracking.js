/**
 * Live ambulance tracking + ETA.
 *
 *   Driver phone  → POST /api/driver/location (GPS every few seconds while on a job)
 *   Demo fallback → POST /api/driver/jobs/:id/simulate drives the unit along the corridor
 *                   road line (indoor demos rarely get a GPS fix). Clearly marked "simulated".
 *
 * ETA = remaining distance / speed. Distance follows the corridor road line when both the
 * ambulance and the destination are near it, otherwise straight-line × 1.3 (road detour).
 * Speed = reported GPS speed when moving, else an assumed 40 km/h ambulance average.
 * This is an estimate for the dispatcher and caller, not routing: it ignores traffic and U-turns.
 */
import { bus } from './events.js';
import { activeJobFor, getJob, UNITS } from './dispatch.js';

const ASSUMED_SPEED_MS = 40 / 3.6;
const ON_ROAD_M = 300;
const positions = new Map(); // unitId -> { lat, lon, speed, heading, accuracy, at, source }
const sims = new Map(); // jobId -> interval handle
let road = []; // [[lat, lon], ...]
let chain = []; // cumulative metres along road

function haversine(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function nearestRoadIndex(p) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < road.length; i += 1) {
    const d = haversine(p, road[i]);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { index: best, dist: bestD };
}

/** Sets the road line and puts each unit's base on it (start, end and middle of the corridor). */
export function initTracking(dataset) {
  road = (dataset?.road?.points || []).map((p) => [Number(p[0]), Number(p[1])]);
  chain = [0];
  for (let i = 1; i < road.length; i += 1) chain.push(chain[i - 1] + haversine(road[i - 1], road[i]));
  if (!road.length) return;
  const spots = [0, road.length - 1, Math.floor(road.length / 2)];
  UNITS.forEach((u, i) => {
    if (Number.isFinite(u.baseLat) && u.id && !/^AMB-0[1-3]$/.test(u.id)) {
      if (!positions.has(u.id)) positions.set(u.id, { lat: u.baseLat, lon: u.baseLon, speed: 0, heading: null, accuracy: null, at: Date.now(), source: 'base' });
      return;
    }
    const [lat, lon] = road[spots[i % spots.length]];
    u.baseLat = lat;
    u.baseLon = lon;
    if (!positions.has(u.id)) positions.set(u.id, { lat, lon, speed: 0, heading: null, accuracy: null, at: Date.now(), source: 'base' });
  });
}

/** Distance from a point to a destination, along the road when both are on it. */
export function routeDistance(from, to) {
  const a = [from.lat, from.lon];
  const b = [to.lat, to.lon];
  if (road.length > 1) {
    const na = nearestRoadIndex(a);
    const nb = nearestRoadIndex(b);
    if (na.dist < ON_ROAD_M && nb.dist < ON_ROAD_M) {
      return { meters: Math.round(na.dist + Math.abs(chain[na.index] - chain[nb.index]) + nb.dist), viaRoad: true };
    }
  }
  return { meters: Math.round(haversine(a, b) * 1.3), viaRoad: false };
}

export function estimateEta(pos, dest) {
  const { meters, viaRoad } = routeDistance(pos, dest);
  const speed = Number(pos.speed) > 5 ? Number(pos.speed) : ASSUMED_SPEED_MS;
  return { distanceMeters: meters, etaSeconds: Math.round(meters / speed), viaRoad };
}

export function unitPosition(unitId) {
  return positions.get(unitId) || null;
}

function clean(loc) {
  const lat = Number(loc?.lat);
  const lon = Number(loc?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return { lat, lon, speed: num(loc.speed), heading: num(loc.heading), accuracy: num(loc.accuracy) };
}

/**
 * Records a unit's position, updates its active job's ETA and pushes it out.
 * @returns {{ position, job } | { error, code }}
 */
export function updateUnitLocation(unitId, loc, source = 'gps') {
  if (!UNITS.some((u) => u.id === unitId)) return { code: 404, error: 'Unknown unit.' };
  const p = clean(loc);
  if (!p) return { code: 400, error: 'Valid lat/lon required.' };
  const position = { ...p, at: Date.now(), source };
  positions.set(unitId, position);

  const job = activeJobFor(unitId);
  let eta = null;
  if (job) {
    eta = estimateEta(position, job.destination);
    job.etaSeconds = eta.etaSeconds;
    job.distanceMeters = eta.distanceMeters;
    job.unitLocation = { lat: position.lat, lon: position.lon, at: position.at, source };
  }
  bus.emit('unitLocation', {
    unitId, position, jobId: job?.id || null, callId: job?.callId || null,
    etaSeconds: eta?.etaSeconds ?? null, distanceMeters: eta?.distanceMeters ?? null,
  });
  return { position, job };
}

/** Builds a path from the unit to the destination: along the road line where possible. */
function buildPath(from, to) {
  const a = [from.lat, from.lon];
  const b = [to.lat, to.lon];
  const pts = [a];
  if (road.length > 1) {
    const na = nearestRoadIndex(a);
    const nb = nearestRoadIndex(b);
    if (na.dist < 2000 && nb.dist < 2000) {
      const step = na.index <= nb.index ? 1 : -1;
      for (let i = na.index; i !== nb.index + step; i += step) pts.push(road[i]);
    }
  }
  pts.push(b);
  return pts;
}

function pointAlong(pts, cum, d) {
  let i = 1;
  while (i < pts.length - 1 && cum[i] < d) i += 1;
  const segLen = cum[i] - cum[i - 1] || 1;
  const t = Math.min(1, Math.max(0, (d - cum[i - 1]) / segLen));
  return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
}

/**
 * Demo: drives the unit to the job destination over `seconds`, one position per tick.
 * Stops when it arrives or the job is no longer active. Positions are tagged 'simulated'.
 */
export function simulateDrive(jobId, { seconds = 45, tickMs = 1000 } = {}) {
  const job = getJob(jobId);
  if (!job) return { code: 404, error: 'Job not found.' };
  if (job.status === 'assigned') return { code: 409, error: 'The driver has not accepted this job yet.' };
  if (job.status !== 'accepted') return { code: 409, error: 'Only an active job can be driven.' };
  stopSimulation(jobId);

  const start = positions.get(job.unitId) || { lat: road[0]?.[0], lon: road[0]?.[1] };
  const pts = buildPath(start, job.destination);
  const cum = [0];
  for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const ticks = Math.max(2, Math.round((seconds * 1000) / tickMs));
  const speed = total / Math.max(1, seconds); // m/s that makes the drive take `seconds`
  let n = 0;

  const handle = setInterval(() => {
    const live = getJob(jobId);
    if (!live || !['assigned', 'accepted'].includes(live.status)) return stopSimulation(jobId);
    n += 1;
    const [lat, lon] = pointAlong(pts, cum, (total * n) / ticks);
    // Report the demo-compressed speed only while moving, so the ETA counts down in step.
    updateUnitLocation(job.unitId, { lat, lon, speed: n < ticks ? Math.max(speed, 5.1) : 0 }, 'simulated');
    if (n >= ticks) stopSimulation(jobId);
    return undefined;
  }, tickMs);
  handle.unref?.();
  sims.set(jobId, handle);
  return { ok: true, meters: Math.round(total), seconds };
}

export function stopSimulation(jobId) {
  const h = sims.get(jobId);
  if (h) clearInterval(h);
  sims.delete(jobId);
}

// A job that ends stops its demo drive.
bus.on('job', (j) => {
  if (!['assigned', 'accepted'].includes(j.status)) { stopSimulation(j.id); return; }
  // From the moment it is assigned, the job shows ETA and distance from where the unit is now.
  if (j.etaSeconds == null && j.destination) {
    const pos = positions.get(j.unitId);
    if (pos) {
      const eta = estimateEta(pos, j.destination);
      j.etaSeconds = eta.etaSeconds;
      j.distanceMeters = eta.distanceMeters;
      j.unitLocation = { lat: pos.lat, lon: pos.lon, at: pos.at, source: pos.source };
    }
  }
});

export function resetTracking() {
  for (const id of [...sims.keys()]) stopSimulation(id);
  positions.clear();
  // Units go back to their base (demo reset): fleet bases and the default-road bases.
  for (const u of UNITS) {
    if (Number.isFinite(u.baseLat)) positions.set(u.id, { lat: u.baseLat, lon: u.baseLon, speed: 0, heading: null, accuracy: null, at: Date.now(), source: 'base' });
  }
}
