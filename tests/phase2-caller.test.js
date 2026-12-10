import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { createApp } from '../server/index.js';
import { resetDispatch, UNITS } from '../server/dispatch.js';
import { attachRealtime } from '../server/realtime.js';

describe('Phase 2: caller app channel', () => {
  let server;
  let base;
  const req = (p, body) =>
    fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: r.status === 204 ? {} : await r.json().catch(() => ({})) }));

  /** Talks through a call until the server stops asking, answering questions sensibly. */
  async function talk(start, firstUtterance) {
    const { callId, token } = start;
    let out = (await req('/api/caller/turn', { callId, token, text: firstUtterance })).body;
    const seen = [out];
    for (let i = 0; i < 8 && !out.end; i += 1) {
      let answer = 'yes';
      if (out.step === 'clarify') answer = out.options?.[0] || 'near the bus stop';
      out = (await req('/api/caller/turn', { callId, token, text: answer })).body;
      seen.push(out);
    }
    return { out, seen };
  }

  before(async () => {
    const app = createApp();
    server = http.createServer(app);
    attachRealtime(server, { unitIds: UNITS.map((u) => u.id) });
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => server.close(r)));
  beforeEach(() => resetDispatch());

  it('runs a full web call: greeting → landmarks → pending dispatcher review, and never leaks the caller token', async () => {
    const start = (await req('/api/caller/start', { lang: 'en-IN' })).body;
    assert.match(start.callId, /^WEB-/);
    assert.ok(start.token && start.prompt);

    const { out } = await talk(start, 'Hyderabad side second petrol pump near');
    assert.equal(out.end, true);
    assert.ok(['pending_dispatcher', 'needs_dispatcher'].includes(out.status), out.status);

    const { calls } = (await req('/api/live-calls')).body;
    const listed = calls.find((c) => c.id === start.callId);
    assert.equal(listed.channel, 'web');
    assert.equal(listed.callerToken, undefined, 'caller token must never be listed to dispatchers');
  });

  it('rejects turns, partials and status without the right caller token', async () => {
    const start = (await req('/api/caller/start', { lang: 'hi-IN' })).body;
    assert.equal((await req('/api/caller/turn', { callId: start.callId, token: 'wrong', text: 'petrol pump' })).status, 404);
    assert.equal((await req('/api/caller/partial', { callId: start.callId, token: 'x', text: 'hi' })).status, 404);
    assert.equal((await req(`/api/caller/status?callId=${start.callId}&token=nope`)).status, 404);
    assert.equal((await req('/api/caller/partial', { ...start, text: 'doosre petrol' })).status, 204);
    const listed = (await req('/api/live-calls')).body.calls.find((c) => c.id === start.callId);
    assert.equal(listed.partial, 'doosre petrol');
  });

  it('a caller cannot confirm: only the dispatcher confirms, then the caller sees the ambulance', async () => {
    const start = (await req('/api/caller/start', { lang: 'en-IN', location: { lat: 17.25, lon: 78.38, accuracy: 30 } })).body;
    const { out } = await talk(start, 'Hyderabad side second petrol pump near');
    assert.equal(out.status, 'pending_dispatcher');
    let status = (await req(`/api/caller/status?callId=${start.callId}&token=${start.token}`)).body;
    assert.equal(status.status, 'pending_dispatcher');
    assert.equal(status.job, null);

    const call = (await req('/api/live-calls')).body.calls.find((c) => c.id === start.callId);
    assert.equal(call.phoneLocation.source, 'caller_gps');

    // Caller follows their call over the socket.
    const updates = [];
    const sock = await new Promise((resolve, reject) => {
      const s = ioClient(base, { auth: { role: 'caller', callId: start.callId, callerToken: start.token }, transports: ['websocket'], reconnection: false });
      s.on('ready', () => resolve(s));
      s.on('connect_error', reject);
    });
    sock.on('caller:update', (v) => updates.push(v));

    assert.equal((await req(`/telephony/dispatcher-confirm/${start.callId}`, { candidateId: call.candidates[0].id })).status, 200);
    assert.equal((await req('/api/dispatch/jobs', { unitId: 'AMB-01', callId: start.callId })).status, 201);
    await new Promise((r) => setTimeout(r, 150));

    status = (await req(`/api/caller/status?callId=${start.callId}&token=${start.token}`)).body;
    assert.equal(status.status, 'dispatcher_confirmed');
    assert.equal(status.job.unitLabel, 'Ambulance 01');
    assert.ok(updates.some((u) => u.job?.status === 'assigned'), 'caller got a pushed update');
    sock.close();
  });

  it('refuses a caller socket with a bad token', async () => {
    const start = (await req('/api/caller/start', { lang: 'en-IN' })).body;
    const err = await new Promise((resolve) => {
      const s = ioClient(base, { auth: { role: 'caller', callId: start.callId, callerToken: 'bad' }, transports: ['websocket'], reconnection: false });
      s.on('connect_error', (e) => { s.close(); resolve(e); });
      s.on('ready', () => { s.close(); resolve(null); });
    });
    assert.ok(err);
  });

  it('server TTS reports not configured without a key, so the app uses the browser voice', async () => {
    const r = await req('/api/tts', { text: 'hello', lang: 'en-IN' });
    if (process.env.SARVAM_API_KEY) return;
    assert.equal(r.status, 501);
    assert.equal(r.body.fallback, 'browser');
  });
});
