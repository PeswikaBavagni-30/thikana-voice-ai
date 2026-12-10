import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { resetDispatch } from '../server/dispatch.js';

describe('Driver dispatch (simulated units)', () => {
  let server;
  let base;
  let lm; // a real landmark from the loaded dataset
  let lm2;
  const json = (p, body, method = 'POST') =>
    fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json() }));
  const get = (p) => fetch(base + p).then((r) => r.json());

  async function phoneCall(CallSid, confirm) {
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid, From: '+910009', ...f }),
    });
    await post('/telephony/voice', {});
    await post('/telephony/lang', { Digits: '1' });
    await post('/telephony/turn', { SpeechResult: 'accident, Hyderabad side doosre petrol pump ke paas' });
    await post('/telephony/turn', { SpeechResult: 'haan' });
    await post('/telephony/turn', { SpeechResult: 'haan' });
    const call = (await get('/api/live-calls')).calls.find((c) => c.id === CallSid);
    if (confirm) await json(`/telephony/dispatcher-confirm/${CallSid}`, { candidateId: call.candidates[0].id });
    return call;
  }

  before(async () => {
    const app = createApp();
    [lm, lm2] = app.locals.dataset.landmarks;
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());
  beforeEach(() => resetDispatch());

  it('refuses to assign a phone call that the dispatcher has not confirmed', async () => {
    await phoneCall('CA-dsp-pending', false);
    const r = await json('/api/dispatch/jobs', { unitId: 'AMB-01', callId: 'CA-dsp-pending' });
    assert.equal(r.status, 409);
  });

  it('assigns a confirmed call using the server-side confirmed location, ignoring client coordinates', async () => {
    const call = await phoneCall('CA-dsp-ok', true);
    const r = await json('/api/dispatch/jobs', {
      unitId: 'AMB-01', callId: 'CA-dsp-ok', destination: { name: 'Fake', lat: 1, lon: 1 },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.job.destination.id, call.candidates[0].id);
    assert.notEqual(r.body.job.destination.lat, 1);
    assert.equal(r.body.job.urgent, true);
  });

  it('driver sees the job and moves it assigned → accepted → arrived only in order', async () => {
    const { body } = await json('/api/dispatch/jobs', {
      unitId: 'AMB-02', destination: { id: lm.id },
    });
    const id = body.job.id;
    assert.equal((await get('/api/driver/AMB-02/job')).job.id, id);
    assert.equal((await json(`/api/driver/jobs/${id}/status`, { status: 'arrived' })).status, 409);
    assert.equal((await json(`/api/driver/jobs/${id}/status`, { status: 'accepted' })).body.job.status, 'accepted');
    assert.equal((await json(`/api/driver/jobs/${id}/status`, { status: 'arrived' })).body.job.status, 'arrived');
    assert.equal((await json(`/api/driver/jobs/${id}/status`, { status: 'dispatched' })).status, 400);
  });

  it('allows one active job per unit and rejects invalid units and destinations', async () => {
    const dest = { id: lm.id };
    assert.equal((await json('/api/dispatch/jobs', { unitId: 'AMB-03', destination: dest })).status, 201);
    assert.equal((await json('/api/dispatch/jobs', { unitId: 'AMB-03', destination: dest })).status, 409);
    assert.equal((await json('/api/dispatch/jobs', { unitId: 'AMB-99', destination: dest })).status, 400);
    assert.equal((await json('/api/dispatch/jobs', { unitId: 'AMB-01', destination: { lat: 'x' } })).status, 400);
    const units = (await get('/api/units')).units;
    assert.equal(units.find((u) => u.id === 'AMB-03').available, false);
  });

  it('dispatcher can cancel an active job, freeing the unit', async () => {
    const { body } = await json('/api/dispatch/jobs', { unitId: 'AMB-01', destination: { id: lm2.id } });
    assert.equal((await json(`/api/dispatch/jobs/${body.job.id}/cancel`)).body.job.status, 'cancelled');
    assert.equal((await get('/api/units')).units.find((u) => u.id === 'AMB-01').available, true);
  });

  it('console assignment ignores client coordinates and rejects unknown destinations', async () => {
    const r = await json('/api/dispatch/jobs', {
      unitId: 'AMB-02', destination: { id: lm.id, name: 'Fake', lat: 1, lon: 1 },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.job.destination.lat, lm.lat);
    assert.equal(r.body.job.destination.name, lm.name);
    const bad = await json('/api/dispatch/jobs', { unitId: 'AMB-03', destination: { lat: 17.27, lon: 78.39 } });
    assert.equal(bad.status, 400);
    const unknown = await json('/api/dispatch/jobs', { unitId: 'AMB-03', destination: { id: 'nope', lat: 17.27, lon: 78.39 } });
    assert.equal(unknown.status, 400);
  });
});
