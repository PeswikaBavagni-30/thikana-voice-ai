/**
 * Emergency-system handoff (112 ERSS / 108): Thikana sends a structured incident packet at
 * each step so a control room's own system can pick it up.
 *
 *   incident.located        dispatcher confirmed a location (phone or caller-app call)
 *   incident.unit_assigned  an ambulance was assigned
 *   incident.status         the ambulance accepted / arrived / was cancelled
 *
 * Delivery
 *   HANDOFF_URL set   → HTTP POST (JSON) with an HMAC-SHA256 signature header
 *                       (X-Thikana-Signature, key HANDOFF_SECRET), 3 attempts with backoff.
 *   HANDOFF_URL unset → delivered to the built-in MOCK receiver (/erss screen).
 *
 * NOT connected to the real 112 / 108 network: that needs a government/operator agreement.
 * The mock receiver exists to show exactly what would be handed over.
 */
import crypto from 'node:crypto';
import { audit, bus } from './events.js';
import { getCall } from './telephony.js';

const MAX_KEPT = 200;
const outbox = []; // newest last: { id, type, incidentId, at, target, status, attempts, error, packet }
const received = []; // mock receiver inbox
let seq = 0;

const hashNumber = (n) =>
  !n || n === 'unknown' || n === 'Caller app' ? null : `sha256:${crypto.createHash('sha256').update(String(n)).digest('hex').slice(0, 16)}`;

/** Builds the packet. Caller numbers are hashed; the transcript goes so call-takers have context. */
export function buildPacket(type, { call = null, job = null } = {}) {
  const loc = call?.confirmed || job?.destination || null;
  return {
    schema: 'thikana.incident/v1',
    type,
    incidentId: call?.id || job?.callId || job?.id,
    sentAt: new Date().toISOString(),
    source: { system: 'thikana', channel: call?.channel || (job?.callId ? 'phone' : 'console') },
    caller: call ? {
      numberHash: hashNumber(call.from),
      language: call.lang,
      urgent: Boolean(call.urgent),
      gpsShared: Boolean(call.phoneLocation),
    } : null,
    location: loc ? {
      lat: loc.lat,
      lon: loc.lon,
      uncertaintyMeters: loc.radiusMeters ?? null,
      landmark: loc.name,
      landmarkType: loc.type,
      kind: 'landmark_reference', // not an exact incident spot: verify on arrival
      confirmedBy: call?.confirmedBy || null,
      confirmedAt: call?.confirmedAt ? new Date(call.confirmedAt).toISOString() : null,
    } : null,
    transcript: (call?.transcript || []).map((t) => t.text).slice(-6),
    unit: job ? {
      id: job.unitId,
      label: job.unitLabel,
      jobId: job.id,
      status: job.status,
      etaSeconds: job.etaSeconds ?? null,
    } : null,
  };
}

function record(entry) {
  outbox.push(entry);
  if (outbox.length > MAX_KEPT) outbox.shift();
}

function mockReceive(packet) {
  received.push({ receivedAt: Date.now(), packet });
  if (received.length > MAX_KEPT) received.shift();
  bus.emit('handoffReceived', packet);
}

async function deliverHttp(url, packet, env) {
  const body = JSON.stringify(packet);
  const headers = { 'Content-Type': 'application/json' };
  if (env.HANDOFF_SECRET) {
    headers['X-Thikana-Signature'] = `sha256=${crypto.createHmac('sha256', env.HANDOFF_SECRET).update(body).digest('hex')}`;
  }
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function sendHandoff(type, ctx, env = process.env) {
  const packet = buildPacket(type, ctx);
  seq += 1;
  const entry = {
    id: seq, type, incidentId: packet.incidentId, at: Date.now(),
    target: env.HANDOFF_URL ? 'http' : 'mock', status: 'pending', attempts: 0, error: null, packet,
  };
  record(entry);

  if (!env.HANDOFF_URL) {
    mockReceive(packet);
    entry.status = 'delivered';
    entry.attempts = 1;
  } else {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      entry.attempts = attempt;
      try {
        await deliverHttp(env.HANDOFF_URL, packet, env);
        entry.status = 'delivered';
        entry.error = null;
        break;
      } catch (e) {
        entry.status = 'failed';
        entry.error = e.message;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }
  audit('handoff.sent', { entity: 'call', entityId: packet.incidentId, data: { type, target: entry.target, status: entry.status, error: entry.error } });
  bus.emit('handoff', entry);
  return entry;
}

export function listHandoffs() {
  return [...outbox].reverse();
}
export function listReceived() {
  return [...received].reverse();
}
export function resetHandoffs() {
  outbox.length = 0;
  received.length = 0;
  sentJobSteps.clear();
  seq = 0;
}

// Triggers: confirmed location, assignment, and later job status changes.
const sentJobSteps = new Set(); // `${jobId}:${createdAt}:${status}` (ids can repeat after a reset)
bus.on('call', (c) => {
  if (c.status === 'dispatcher_confirmed' && c.confirmed && !c.handoffLocatedAt) {
    c.handoffLocatedAt = Date.now(); // send once per call
    sendHandoff('incident.located', { call: c }).catch(() => {});
  }
});
bus.on('job', (j) => {
  const key = `${j.id}:${j.createdAt}:${j.status}`;
  if (sentJobSteps.has(key)) return;
  sentJobSteps.add(key);
  if (sentJobSteps.size > 5000) sentJobSteps.delete(sentJobSteps.values().next().value);
  const call = j.callId ? getCall(j.callId) : null;
  const first = (j.history?.length || 1) <= 1;
  sendHandoff(first ? 'incident.unit_assigned' : 'incident.status', { call, job: j }).catch(() => {});
});

export function registerHandoffRoutes(app, guard) {
  app.get('/api/handoffs', guard, (_req, res) => res.json({ handoffs: listHandoffs() }));
  app.get('/api/erss/inbox', guard, (_req, res) => res.json({
    note: 'Simulated 112/108 receiver. Not connected to the real emergency network.',
    target: process.env.HANDOFF_URL ? 'http' : 'mock',
    packets: listReceived(),
  }));
  // Mock receiver endpoint: point HANDOFF_URL at this to exercise real HTTP delivery end to end.
  app.post('/api/erss/receive', (req, res) => {
    if (!req.body || req.body.schema !== 'thikana.incident/v1') return res.status(400).json({ error: 'Not a Thikana incident packet.' });
    if (process.env.HANDOFF_SECRET) {
      const expected = `sha256=${crypto.createHmac('sha256', process.env.HANDOFF_SECRET).update(JSON.stringify(req.body)).digest('hex')}`;
      const given = String(req.headers['x-thikana-signature'] || '');
      if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
        return res.status(401).json({ error: 'Bad signature.' });
      }
    }
    mockReceive(req.body);
    return res.status(202).json({ accepted: true });
  });
}
