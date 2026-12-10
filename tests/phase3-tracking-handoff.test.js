import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { createApp } from '../server/index.js';
import { resetDispatch, UNITS } from '../server/dispatch.js';
import { resetAuth } from '../server/auth.js';
import { attachRealtime } from '../server/realtime.js';
import { estimateEta, resetTracking, initTracking } from '../server/tracking.js';
import { resetHandoffs } from '../server/handoff.js';

describe('Phase 3: live tracking, ETA, 112 handoff', () => {
  let server;
  let base;
  let dataset;
  let lm;
  const req = (p, body, token) =>
    fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  before(async () => {
    const app = createApp();
    dataset = app.locals.dataset;
    // A roadside landmark near the middle of the corridor.
    lm = dataset.landmarks.find((l) => l.relevanceClass === 'roadside') || dataset.landmarks[0];
    server = http.createServer(app);
    attachRealtime(server, { unitIds: UNITS.map((u) => u.id) });
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    resetDispatch(); resetTracking(); resetHandoffs(); resetAuth(); initTracking(dataset);
  });
  afterEach(() => { delete process.env.AUTH_ENABLED; delete process.env.HANDOFF_URL; delete process.env.HANDOFF_SECRET; });

  it('units start at bases on the corridor and are listed with positions', async () => {
    const { units } = (await req('/api/units')).body;
    assert.ok(units.length >= 3);
    assert.deepEqual(units.slice(0, 3).map((u) => u.id), ['AMB-01', 'AMB-02', 'AMB-03']);
    for (const u of units) assert.ok(Number.isFinite(u.position.lat) && u.position.source === 'base');
  });

  it('ETA follows the road and shrinks as the ambulance gets closer', () => {
    const pts = dataset.road.points;
    const dest = { lat: pts[300][0], lon: pts[300][1] };
    const far = estimateEta({ lat: pts[0][0], lon: pts[0][1] }, dest);
    const near = estimateEta({ lat: pts[280][0], lon: pts[280][1] }, dest);
    assert.equal(far.viaRoad, true);
    assert.ok(far.distanceMeters > near.distanceMeters);
    assert.ok(far.etaSeconds > near.etaSeconds && near.etaSeconds > 0);
  });

  it('driver GPS updates the job ETA and is pushed to the console', async () => {
    const job = (await req('/api/dispatch/jobs', { unitId: 'AMB-01', destination: { id: lm.id } })).body.job;
    const sock = await new Promise((resolve) => {
      const s = ioClient(base, { transports: ['websocket'], reconnection: false });
      s.on('ready', () => resolve(s));
    });
    const seen = [];
    sock.on('unit:location', (u) => seen.push(u));
    const p = dataset.road.points[10];
    const r = await req('/api/driver/location', { unitId: 'AMB-01', lat: p[0], lon: p[1], speed: 0 });
    assert.equal(r.status, 200);
    assert.ok(r.body.job.etaSeconds > 0);
    await wait(100);
    assert.equal(seen[0]?.jobId, job.id);
    assert.ok(seen[0].etaSeconds > 0);
    sock.close();
    assert.equal((await req('/api/driver/location', { unitId: 'AMB-01', lat: 'x', lon: 1 })).status, 400);
  });

  it('a logged-in driver can only report their own unit position', async () => {
    process.env.AUTH_ENABLED = 'true';
    const tok = (await req('/api/auth/login', { role: 'driver', pin: '3344', unitId: 'AMB-02' })).body.token;
    const p = dataset.road.points[5];
    const r = await req('/api/driver/location', { unitId: 'AMB-01', lat: p[0], lon: p[1] }, tok);
    assert.equal(r.status, 200);
    assert.equal(r.body.position.lat, p[0]);
    const { units } = (await req('/api/units')).body;
    assert.equal(units.find((u) => u.id === 'AMB-02').position.lat, p[0], 'token unit wins over body unitId');
    assert.notEqual(units.find((u) => u.id === 'AMB-01').position.lat, p[0]);
  });

  it('simulated drive moves the ambulance to the destination and the ETA counts down', async () => {
    const job = (await req('/api/dispatch/jobs', { unitId: 'AMB-02', destination: { id: lm.id } })).body.job;
    await req(`/api/driver/jobs/${job.id}/status`, { status: 'accepted' });
    const sim = await req(`/api/dispatch/jobs/${job.id}/simulate`, { seconds: 5 });
    assert.equal(sim.status, 200);
    await wait(1600);
    const mid = (await req('/api/dispatch/jobs')).body.jobs.find((j) => j.id === job.id);
    assert.equal(mid.unitLocation.source, 'simulated');
    await wait(4500);
    const end = (await req('/api/dispatch/jobs')).body.jobs.find((j) => j.id === job.id);
    assert.ok(end.distanceMeters < 50, `ended ${end.distanceMeters} m away`);
    assert.ok(end.etaSeconds < mid.etaSeconds);
  });

  it('sends incident packets to the mock 112 receiver at confirm → assign → status', async () => {
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid: 'CA-erss', From: '+919999999999', ...f }),
    });
    await post('/telephony/voice', {});
    await post('/telephony/lang', { Digits: '1' });
    await post('/telephony/turn', { SpeechResult: 'accident, Hyderabad side doosre petrol pump ke paas' });
    await post('/telephony/turn', { SpeechResult: 'haan' });
    await post('/telephony/turn', { SpeechResult: 'haan' });
    const call = (await req('/api/live-calls')).body.calls.find((c) => c.id === 'CA-erss');
    await req('/telephony/dispatcher-confirm/CA-erss', { candidateId: call.candidates[0].id });
    const job = (await req('/api/dispatch/jobs', { unitId: 'AMB-03', callId: 'CA-erss' })).body.job;
    await req(`/api/driver/jobs/${job.id}/status`, { status: 'accepted' });
    await wait(50);

    const { packets } = (await req('/api/erss/inbox')).body;
    const types = packets.map((x) => x.packet.type).reverse();
    assert.deepEqual(types, ['incident.located', 'incident.unit_assigned', 'incident.status']);
    const located = packets.at(-1).packet;
    assert.equal(located.incidentId, 'CA-erss');
    assert.equal(located.location.kind, 'landmark_reference');
    assert.equal(located.caller.urgent, true);
    assert.match(located.caller.numberHash, /^sha256:/);
    assert.ok(!JSON.stringify(located).includes('9999999999'), 'raw caller number must not be handed over');
  });

  it('delivers over HTTP with an HMAC signature when HANDOFF_URL is set', async () => {
    process.env.HANDOFF_URL = `${base}/api/erss/receive`;
    process.env.HANDOFF_SECRET = 'test-secret';
    await req('/api/dispatch/jobs', { unitId: 'AMB-01', destination: { id: lm.id } });
    await wait(300);
    const out = (await req('/api/handoffs')).body.handoffs[0];
    assert.equal(out.target, 'http');
    assert.equal(out.status, 'delivered');
    // Unsigned packets are rejected by the receiver when a secret is configured.
    const bad = await req('/api/erss/receive', { schema: 'thikana.incident/v1', type: 'incident.located' });
    assert.equal(bad.status, 401);
  });
});
