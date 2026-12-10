import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { createApp } from '../server/index.js';
import { resetDispatch, UNITS } from '../server/dispatch.js';
import { resetAuth } from '../server/auth.js';
import { attachRealtime } from '../server/realtime.js';

describe('Phase 1 platform: auth, audit, realtime', () => {
  let server;
  let base;
  let lm;
  const req = (p, { body, token, method = body ? 'POST' : 'GET' } = {}) =>
    fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const login = (role, extra = {}) =>
    req('/api/auth/login', { body: { role, pin: { dispatcher: '1122', driver: '3344', admin: '9900' }[role], ...extra } })
      .then((r) => r.body.token);

  before(async () => {
    const app = createApp();
    lm = app.locals.dataset.landmarks[0];
    server = http.createServer(app);
    attachRealtime(server, { unitIds: UNITS.map((u) => u.id) });
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));
  beforeEach(() => { resetDispatch(); resetAuth(); });
  afterEach(() => { delete process.env.AUTH_ENABLED; });

  it('guards pass through when auth is off', async () => {
    assert.equal((await req('/api/auth/me')).body.enabled, false);
    assert.equal((await req('/api/live-calls')).status, 200);
  });

  it('with auth on: rejects anonymous and wrong-role requests, accepts the right role', async () => {
    process.env.AUTH_ENABLED = 'true';
    assert.equal((await req('/api/live-calls')).status, 401);
    assert.equal((await req('/api/auth/login', { body: { role: 'dispatcher', pin: '0000' } })).status, 401);

    const disp = await login('dispatcher', { name: 'Asha' });
    const drv = await login('driver', { unitId: 'AMB-02' });
    assert.ok(disp && drv);
    assert.equal((await req('/api/live-calls', { token: disp })).status, 200);
    assert.equal((await req('/api/live-calls', { token: drv })).status, 403);
    assert.equal((await req('/api/dispatch/jobs', { token: drv, body: { unitId: 'AMB-02', destination: { id: lm.id } } })).status, 403);

    const job = await req('/api/dispatch/jobs', { token: disp, body: { unitId: 'AMB-02', destination: { id: lm.id } } });
    assert.equal(job.status, 201);
    assert.equal(job.body.job.history[0].by, 'Asha');

    // Driver bound to AMB-02 can see/update only AMB-02.
    assert.equal((await req('/api/driver/AMB-02/job', { token: drv })).body.job.id, job.body.job.id);
    assert.equal((await req('/api/driver/AMB-01/job', { token: drv })).status, 403);
    const drv1 = await login('driver', { unitId: 'AMB-01' });
    assert.equal((await req(`/api/driver/jobs/${job.body.job.id}/status`, { token: drv1, body: { status: 'accepted' } })).status, 403);
    assert.equal((await req(`/api/driver/jobs/${job.body.job.id}/status`, { token: drv, body: { status: 'accepted' } })).status, 200);

    // Admin passes every guard; tampered tokens fail.
    assert.equal((await req('/api/live-calls', { token: await login('admin') })).status, 200);
    assert.equal((await req('/api/live-calls', { token: `${disp.split('.')[0]}.forged` })).status, 401);
  });

  it('driver login requires a real unit', async () => {
    assert.equal((await req('/api/auth/login', { body: { role: 'driver', pin: '3344', unitId: 'AMB-99' } })).status, 400);
  });

  it('records an audit trail for job creation and status changes, with the actor', async () => {
    const { body } = await req('/api/dispatch/jobs', { body: { unitId: 'AMB-03', destination: { id: lm.id } } });
    await req(`/api/driver/jobs/${body.job.id}/status`, { body: { status: 'accepted' } });
    const { events } = (await req(`/api/audit?entityId=${body.job.id}`)).body;
    const jobEvents = events.filter((e) => e.type.startsWith('job.'));
    assert.deepEqual(jobEvents.slice(0, 2).map((e) => e.type), ['job.status', 'job.created']); // newest first
    assert.ok(events.some((e) => e.type === 'handoff.sent'), 'handoff to 112 mock is audited too');
    assert.equal(jobEvents[0].data.status, 'accepted');
    assert.ok(jobEvents[0].id > 0);
  });

  it('pushes job updates over Socket.IO to dispatchers and only the assigned unit', async () => {
    const connect = (auth) => new Promise((resolve, reject) => {
      const s = ioClient(base, { auth, transports: ['websocket'], reconnection: false });
      s.on('ready', () => resolve(s));
      s.on('connect_error', reject);
    });
    const dispatcher = await connect({});
    const amb1 = await connect({ role: 'driver', unitId: 'AMB-01' });
    const amb2 = await connect({ role: 'driver', unitId: 'AMB-02' });
    const got = { dispatcher: [], amb1: [], amb2: [] };
    dispatcher.on('job:update', (j) => got.dispatcher.push(j.id));
    amb1.on('job:update', (j) => got.amb1.push(j.id));
    amb2.on('job:update', (j) => got.amb2.push(j.id));

    const { body } = await req('/api/dispatch/jobs', { body: { unitId: 'AMB-01', destination: { id: lm.id } } });
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(got.dispatcher, [body.job.id]);
    assert.deepEqual(got.amb1, [body.job.id]);
    assert.deepEqual(got.amb2, []);
    [dispatcher, amb1, amb2].forEach((s) => s.close());
  });

  it('refuses sockets without a token when auth is on', async () => {
    process.env.AUTH_ENABLED = 'true';
    const err = await new Promise((resolve) => {
      const s = ioClient(base, { transports: ['websocket'], reconnection: false });
      s.on('connect_error', (e) => { s.close(); resolve(e); });
      s.on('ready', () => { s.close(); resolve(null); });
    });
    assert.ok(err, 'expected the connection to be refused');
  });
});
