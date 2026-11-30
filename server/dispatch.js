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
 *   - Everything is in memory and resets on restart. Units are demo units, not real vehicles.
 */
import { getCall } from './telephony.js';

export const UNITS = [
  { id: 'AMB-01', label: 'Ambulance 01', base: 'Shamshabad' },
  { id: 'AMB-02', label: 'Ambulance 02', base: 'Aramghar' },
  { id: 'AMB-03', label: 'Ambulance 03', base: 'Attapur' },
];

const ACTIVE = new Set(['assigned', 'accepted']);
const NEXT = { assigned: ['accepted', 'cancelled'], accepted: ['arrived', 'cancelled'] };

/** jobId -> job */
const jobs = new Map();
let seq = 0;

export function resetDispatch() {
  jobs.clear();
  seq = 0;
}

function activeJobFor(unitId) {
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
}

/**
 * Creates a job. Returns { job } or { error, code }.
 */
export function createJob({ unitId, callId = null, destination, directions = '', urgent = false }) {
  const unit = UNITS.find((u) => u.id === unitId);
  if (!unit) return { code: 400, error: 'Unknown unit.' };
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
    dest = cleanDestination(destination);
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
    history: [{ status: 'assigned', at: now, by: 'dispatcher' }],
  };
  jobs.set(job.id, job);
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

export function listUnits() {
  return UNITS.map((u) => {
    const job = activeJobFor(u.id);
    return { ...u, available: !job, jobId: job?.id || null, jobStatus: job?.status || null };
  });
}

export function registerDispatchRoutes(app) {
  const send = (res, r) => (r.error ? res.status(r.code).json({ error: r.error }) : res.json(r));

  app.get('/api/units', (_req, res) => res.json({ units: listUnits() }));

  app.get('/api/dispatch/jobs', (_req, res) =>
    res.json({ jobs: [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt) })
  );

  app.post('/api/dispatch/jobs', (req, res) => {
    const r = createJob(req.body || {});
    if (r.error) return res.status(r.code).json({ error: r.error });
    return res.status(201).json(r);
  });

  app.post('/api/dispatch/jobs/:jobId/cancel', (req, res) =>
    send(res, updateJobStatus(req.params.jobId, 'cancelled', 'dispatcher'))
  );

  app.get('/api/driver/:unitId/job', (req, res) => {
    const unit = UNITS.find((u) => u.id === req.params.unitId);
    if (!unit) return res.status(404).json({ error: 'Unknown unit.' });
    return res.json({ unit, job: activeJobFor(unit.id) || latestJobFor(unit.id) });
  });

  app.post('/api/driver/jobs/:jobId/status', (req, res) => {
    const status = req.body?.status;
    if (!['accepted', 'arrived'].includes(status)) {
      return res.status(400).json({ error: 'Driver status must be "accepted" or "arrived".' });
    }
    return send(res, updateJobStatus(req.params.jobId, status, 'driver'));
  });
}
