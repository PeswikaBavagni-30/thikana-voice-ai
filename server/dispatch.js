/**
 * Simulated ambulance dispatch: the dispatcher assigns a CONFIRMED location to a unit,
 * and the unit's driver dashboard (/driver) picks it up by polling.
 *
 * Rules:
 *   - Only a dispatcher-confirmed location can be assigned. For phone calls the server
 *     uses its own record of the confirmed candidate (call.confirmed); the browser
 *     cannot substitute a different destination.
 *   - One active job (assigned/accepted) per unit.
 *   - Driver status moves forward only: assigned → accepted → arrived.
 *   - Jobs live in memory and are written through to Postgres by store.js when DATABASE_URL
 *     is set (restored on restart). Units are demo units, not real vehicles.
 */
import { audit, bus } from './events.js';
import { getCall } from './telephony.js';
import { simulateDrive, unitPosition, updateUnitLocation } from './tracking.js';
import { allCorridors } from './corridors.js';
import { getPlace } from './geocode.js';
import fs from 'node:fs';

/** Unit statuses a dispatcher (or the unit's own driver) can set. "on_job" comes from jobs. */
export const UNIT_STATUSES = ['available', 'busy', 'off_duty'];

/**
 * Demo units. AMB-01..03 sit on the default road (bases set by initTracking); the rest come
 * from data/fleet.json (FICTIONAL positions and statuses, see scripts/make-fleet.mjs).
 */
export const UNITS = [
  { id: 'AMB-01', label: 'Ambulance 01', base: 'Shamshabad', vehicleType: 'ALS', status: 'available' },
  { id: 'AMB-02', label: 'Ambulance 02', base: 'Aramghar', vehicleType: 'BLS', status: 'available' },
  { id: 'AMB-03', label: 'Ambulance 03', base: 'Attapur', vehicleType: 'BLS', status: 'available' },
];
const FLEET_FILE = new URL('../data/fleet.json', import.meta.url);
const SEED_STATUS = new Map(UNITS.map((u) => [u.id, u.status]));
if (process.env.THIKANA_FLEET !== 'off' && fs.existsSync(FLEET_FILE)) {
  try {
    for (const u of JSON.parse(fs.readFileSync(FLEET_FILE, 'utf8')).units || []) {
      if (!u?.id || UNITS.some((x) => x.id === u.id) || !Number.isFinite(u.lat) || !Number.isFinite(u.lon)) continue;
      const status = UNIT_STATUSES.includes(u.status) ? u.status : 'available';
      UNITS.push({ id: u.id, label: u.label || u.id, base: u.station || '', city: u.city || '', vehicleType: u.vehicleType || 'BLS', status, baseLat: u.lat, baseLon: u.lon });
      SEED_STATUS.set(u.id, status);
    }
  } catch (e) {
    console.warn(`[thikana-fleet] could not read data/fleet.json: ${e.message}`);
  }
}

/** Sets a unit's availability (dispatcher, or the unit's own driver). */
export function setUnitStatus(unitId, status, by = 'dispatcher') {
  const unit = UNITS.find((u) => u.id === unitId);
  if (!unit) return { code: 404, error: 'Unknown unit.' };
  if (!UNIT_STATUSES.includes(status)) return { code: 400, error: `Status must be one of: ${UNIT_STATUSES.join(', ')}.` };
  unit.status = status;
  unit.statusUpdatedAt = Date.now();
  audit('unit.status', { entity: 'unit', entityId: unitId, actor: by, data: { status } });
  bus.emit('unit', unit);
  return { unit: unitView(unit) };
}

/** Restores saved unit statuses (store.js) and resets them for demos. */
export function hydrateUnits(rows = []) {
  for (const r of rows) {
    const u = UNITS.find((x) => x.id === r.id);
    if (u && UNIT_STATUSES.includes(r.status)) u.status = r.status;
  }
}
export function resetUnitStatuses() {
  for (const u of UNITS) u.status = SEED_STATUS.get(u.id) || 'available';
}

const ACTIVE = new Set(['assigned', 'accepted']);
const NEXT = { assigned: ['accepted', 'cancelled'], accepted: ['arrived', 'cancelled'] };

/** jobId -> job */
const jobs = new Map();
let seq = 0;

export function resetDispatch() {
  jobs.clear();
  seq = 0;
  resetUnitStatuses();
}

/** Restores jobs loaded from the store at startup. */
export function hydrateJobs(list = []) {
  jobs.clear();
  for (const j of list) if (j?.id) jobs.set(j.id, j);
  seq = list.reduce((m, j) => Math.max(m, Number(String(j.id).replace(/\D/g, '')) || 0), 0);
}

export function activeJobFor(unitId) {
  return [...jobs.values()].find((j) => j.unitId === unitId && ACTIVE.has(j.status)) || null;
}

function latestJobFor(unitId) {
  const list = [...jobs.values()].filter((j) => j.unitId === unitId);
  return list.sort((a, b) => b.createdAt - a.createdAt)[0] || null;
}

function cleanDestination(d) {
  if (!d || typeof d !== 'object') return null;
  const lat = Number(d.lat);
  const lon = Number(d.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return {
    id: d.id ? String(d.id) : null,
    name: String(d.name || 'Landmark reference').slice(0, 120),
    type: String(d.type || 'landmark').slice(0, 40),
    lat,
    lon,
    radiusMeters: Number.isFinite(Number(d.radiusMeters)) ? Number(d.radiusMeters) : null,
    dataSource: String(d.dataSource || 'osm').slice(0, 20),
  };
}

function setStatus(job, status, by) {
  job.status = status;
  job.updatedAt = Date.now();
  job.history.push({ status, at: job.updatedAt, by });
  audit('job.status', { entity: 'job', entityId: job.id, actor: by, data: { status, unitId: job.unitId, callId: job.callId } });
  bus.emit('job', job);
}

/**
 * Console (non-phone) destinations must be a landmark the server knows: an OSM landmark
 * or a session custom pin. The server substitutes its own name/coordinates, so a browser
 * cannot dispatch an ambulance to arbitrary coordinates.
 */
function verifiedConsoleDestination(d, dataset) {
  if (!dataset) return cleanDestination(d); // unit-test / standalone use without a dataset
  if (!d || typeof d !== 'object' || !d.id) return null;
  const id = String(d.id);
  // Any corridor's landmarks or custom pins, or a place the geocoder returned to this server.
  const pools = allCorridors().length ? allCorridors() : [dataset];
  const findKnown = (x) => pools.flatMap((c) => [...(c.landmarks || []), ...(c.customLandmarks || [])])
    .find((lm) => String(lm.id) === x) || getPlace(x);
  // "Just after SBI Toll Plaza": an estimated spot a short way along the road from a known
  // landmark (id "offset:<landmark id>:<before|after>:<side>"). Verify the landmark; accept the
  // spot only when it stays within 600 m of it.
  const off = id.match(/^offset:(.+):(before|after):[^:]*$/);
  if (off) {
    const anchor = findKnown(off[1]);
    const lat = Number(d.lat);
    const lon = Number(d.lon);
    if (!anchor || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const meters = Math.hypot((lat - anchor.lat) * 111320, (lon - anchor.lon) * 111320 * Math.cos((anchor.lat * Math.PI) / 180));
    if (meters > 600) return null;
    const radius = Number(d.radiusMeters);
    return cleanDestination({
      id,
      name: String(d.label || d.name || '').replace(/[<>]/g, '').trim().slice(0, 120) || `${off[2] === 'before' ? 'Just before' : 'Just after'} ${anchor.name}`,
      type: 'estimated_spot',
      lat,
      lon,
      radiusMeters: Number.isFinite(radius) ? Math.min(Math.max(radius, 0), 5000) : 150,
      dataSource: anchor.dataSource || 'osm',
    });
  }
  const known = findKnown(id);
  if (!known) return null;
  const radius = Number(d.radiusMeters);
  // Coordinates always come from the server; the label may be the caller's own words
  // ("Electronic City Toll Plaza") instead of the raw map label.
  const label = String(d.label || '').replace(/[<>]/g, '').trim().slice(0, 120);
  // The dispatcher may nudge the pin along the road ("200 m towards Silk Board"): accept
  // that spot only when it stays within 1.5 km of the known landmark.
  const lat = Number(d.lat);
  const lon = Number(d.lon);
  const nudged = d.nudged && Number.isFinite(lat) && Number.isFinite(lon)
    && Math.hypot((lat - known.lat) * 111320, (lon - known.lon) * 111320 * Math.cos((known.lat * Math.PI) / 180)) <= 1500;
  return cleanDestination({
    id: known.id,
    name: label || known.name,
    type: known.type,
    lat: nudged ? lat : known.lat,
    lon: nudged ? lon : known.lon,
    radiusMeters: Number.isFinite(radius) ? Math.min(Math.max(radius, 0), 5000) : null,
    dataSource: known.dataSource || (known.custom ? 'custom' : 'osm'),
  });
}

/**
 * Creates a job. Returns { job } or { error, code }.
 */
export function createJob({ unitId, callId = null, destination, directions = '', urgent = false }, dataset = null, actor = 'dispatcher') {
  const unit = UNITS.find((u) => u.id === unitId);
  if (!unit) return { code: 400, error: 'Unknown unit.' };
  if (unit.status && unit.status !== 'available') {
    return { code: 409, error: `${unit.label} is ${unit.status.replace('_', ' ')} and cannot be assigned.` };
  }
  if (activeJobFor(unitId)) return { code: 409, error: `${unit.label} already has an active job.` };

  let dest;
  let isUrgent = Boolean(urgent);
  if (callId) {
    const call = getCall(callId);
    if (!call) return { code: 404, error: 'Call not found.' };
    if (call.status !== 'dispatcher_confirmed' || !call.confirmed) {
      return { code: 409, error: 'Only a dispatcher-confirmed location can be assigned.' };
    }
    // Server authority: use the confirmed candidate, never a client-supplied one.
    dest = cleanDestination(call.confirmed);
    isUrgent = Boolean(call.urgent);
    const already = [...jobs.values()].find((j) => j.callId === callId && ACTIVE.has(j.status));
    if (already) return { code: 409, error: `This call is already assigned to ${already.unitId}.` };
  } else {
    dest = verifiedConsoleDestination(destination, dataset);
    if (!dest) {
      return { code: 400, error: 'Destination must be a resolved landmark known to the server.' };
    }
  }
  if (!dest) return { code: 400, error: 'A valid confirmed destination (lat/lon) is required.' };

  seq += 1;
  const now = Date.now();
  const job = {
    id: `JOB-${String(seq).padStart(4, '0')}`,
    unitId,
    unitLabel: unit.label,
    callId,
    destination: dest,
    directions: String(directions || '').slice(0, 600),
    urgent: isUrgent,
    status: 'assigned',
    createdAt: now,
    updatedAt: now,
    history: [{ status: 'assigned', at: now, by: actor }],
  };
  jobs.set(job.id, job);
  audit('job.created', {
    entity: 'job', entityId: job.id, actor,
    data: { unitId, callId, urgent: isUrgent, destination: { id: dest.id, name: dest.name, lat: dest.lat, lon: dest.lon } },
  });
  bus.emit('job', job);
  return { job };
}

export function updateJobStatus(jobId, status, by) {
  const job = jobs.get(jobId);
  if (!job) return { code: 404, error: 'Job not found.' };
  if (!(NEXT[job.status] || []).includes(status)) {
    return { code: 409, error: `Cannot change job from "${job.status}" to "${status}".` };
  }
  setStatus(job, status, by);
  return { job };
}

/** The active (or most recent) job for a call, if any. */
export function jobForCall(callId) {
  if (!callId) return null;
  const list = [...jobs.values()].filter((j) => j.callId === callId).sort((a, b) => b.createdAt - a.createdAt);
  return list.find((j) => ACTIVE.has(j.status)) || list[0] || null;
}

/** Looks up a job by id. */
export function getJob(jobId) {
  return jobs.get(jobId) || null;
}

function unitView(u) {
  const job = activeJobFor(u.id);
  const status = job ? 'on_job' : (u.status || 'available');
  return { ...u, status, available: status === 'available', jobId: job?.id || null, jobStatus: job?.status || null, position: unitPosition(u.id) };
}

export function listUnits() {
  return UNITS.map(unitView);
}

export function registerDispatchRoutes(app, dataset = null) {
  const send = (res, r) => (r.error ? res.status(r.code).json({ error: r.error }) : res.json(r));

  app.get('/api/units', (_req, res) => res.json({ units: listUnits() }));

  app.get('/api/dispatch/jobs', (_req, res) =>
    res.json({ jobs: [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt) })
  );

  app.post('/api/dispatch/jobs', (req, res) => {
    const r = createJob(req.body || {}, dataset, req.user?.name || 'dispatcher');
    if (r.error) return res.status(r.code).json({ error: r.error });
    return res.status(201).json(r);
  });

  app.post('/api/dispatch/jobs/:jobId/cancel', (req, res) =>
    send(res, updateJobStatus(req.params.jobId, 'cancelled', req.user?.name || 'dispatcher'))
  );

  app.get('/api/driver/:unitId/job', (req, res) => {
    const unit = UNITS.find((u) => u.id === req.params.unitId);
    if (!unit) return res.status(404).json({ error: 'Unknown unit.' });
    if (req.user?.role === 'driver' && req.user.unitId !== unit.id) {
      return res.status(403).json({ error: `Logged in as ${req.user.unitId}, not ${unit.id}.` });
    }
    return res.json({ unit, job: activeJobFor(unit.id) || latestJobFor(unit.id) });
  });

  // Driver phone GPS (or any unit position source). Drivers can only move their own unit.
  app.post('/api/driver/location', (req, res) => {
    const unitId = req.user?.role === 'driver' ? req.user.unitId : String(req.body?.unitId || '');
    return send(res, updateUnitLocation(unitId, req.body || {}, 'gps'));
  });

  // Dispatcher can also start the demo drive from the console.
  app.post('/api/dispatch/jobs/:jobId/simulate', (req, res) => {
    const seconds = Math.min(Math.max(Number(req.body?.seconds) || 45, 5), 600);
    return send(res, simulateDrive(req.params.jobId, { seconds }));
  });

  // Demo: drive the unit along the road to the destination (indoor demos have no GPS fix).
  app.post('/api/driver/jobs/:jobId/simulate', (req, res) => {
    const job = jobs.get(req.params.jobId);
    if (job && req.user?.role === 'driver' && req.user.unitId !== job.unitId) {
      return res.status(403).json({ error: `This job belongs to ${job.unitId}.` });
    }
    const seconds = Math.min(Math.max(Number(req.body?.seconds) || 45, 5), 600);
    return send(res, simulateDrive(req.params.jobId, { seconds }));
  });

  app.post('/api/driver/jobs/:jobId/status', (req, res) => {
    const status = req.body?.status;
    if (!['accepted', 'arrived'].includes(status)) {
      return res.status(400).json({ error: 'Driver status must be "accepted" or "arrived".' });
    }
    const job = jobs.get(req.params.jobId);
    if (job && req.user?.role === 'driver' && req.user.unitId !== job.unitId) {
      return res.status(403).json({ error: `This job belongs to ${job.unitId}.` });
    }
    return send(res, updateJobStatus(req.params.jobId, status, req.user?.name || 'driver'));
  });
}

/** Every job held in memory (analytics). */
export function listAllJobs() {
  return [...jobs.values()].map((j) => ({ ...j }));
}
