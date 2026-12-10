import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { createApp } from '../server/index.js';
import { UNITS } from '../server/dispatch.js';
import { attachRealtime } from '../server/realtime.js';

/** Phase 8: demo reset / scenario, and the offline map-tile cache. */
describe('Phase 8: demo controls + tile cache', () => {
  let server;
  let base;
  let tileSrv;
  let tileHits = 0;
  let tileDown = false;
  let tmp;
  const saved = {};

  const req = (p, body) => fetch(base + p, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  before(async () => {
    for (const k of ['TILE_URL', 'TILE_CACHE_DIR', 'TILES_OFFLINE']) saved[k] = process.env[k];
    tileSrv = http.createServer((q, res) => {
      tileHits += 1;
      if (tileDown) { res.statusCode = 503; return res.end(); }
      res.setHeader('Content-Type', 'image/png');
      return res.end(Buffer.from(`PNG${q.url}`));
    });
    await new Promise((r) => tileSrv.listen(0, r));
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-p8-'));
    process.env.TILE_URL = `http://127.0.0.1:${tileSrv.address().port}/{z}/{x}/{y}.png`;
    process.env.TILE_CACHE_DIR = tmp;
    const app = createApp();
    server = http.createServer(app);
    attachRealtime(server, { unitIds: UNITS.map((u) => u.id) });
    await new Promise((r) => server.listen(0, r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    tileSrv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  });

  it('loads a realistic scenario: Hindi ready to confirm, Telugu mid-question, Bengaluru named place', async () => {
    const r = await req('/api/demo/scenario', {});
    assert.equal(r.status, 201);
    const [hi, te, en] = r.body.calls;
    assert.equal(hi.lang, 'hi-IN');
    assert.equal(hi.status, 'pending_dispatcher');
    assert.equal(te.status, 'active');
    // Unit tests load only the Hyderabad road (tests/setup.mjs), so Silk Board is unknown here and the
    // call goes to a human; with the seeded Bengaluru roads it pins Silk Board (checked live).
    assert.equal(en.status, 'needs_dispatcher');
    const calls = (await req('/api/live-calls')).body.calls;
    assert.equal(calls.find((c) => c.id === hi.id).urgent, true, 'bleeding caller flagged urgent');
  });

  it('reset clears calls and jobs, keeps the audit trail, and tells every screen', async () => {
    const calls = (await req('/api/live-calls')).body.calls;
    const pending = calls.find((c) => c.status === 'pending_dispatcher');
    await req(`/telephony/dispatcher-confirm/${pending.id}`, { candidateId: pending.candidates[0].id });
    assert.equal((await req('/api/dispatch/jobs', { unitId: 'AMB-01', callId: pending.id })).status, 201);

    const sock = await new Promise((resolve, reject) => {
      const s = ioClient(base, { auth: { role: 'dispatcher' }, transports: ['websocket'], reconnection: false });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    const told = new Promise((r) => sock.once('demo:reset', () => r(true)));

    assert.equal((await req('/api/demo/reset', {})).status, 200);
    assert.equal(await told, true);
    sock.close();
    assert.equal((await req('/api/live-calls')).body.calls.length, 0);
    const units = (await req('/api/units')).body.units;
    assert.ok(units.every((u) => !u.activeJob && !u.job), 'no unit still busy');
    const events = (await req('/api/audit?limit=500')).body.events;
    assert.ok(events.some((e) => e.type === 'demo.reset'));
    assert.ok(events.some((e) => e.type === 'job.created'), 'history kept');
  });

  it('serves map tiles from the cache after the first view', async () => {
    tileHits = 0;
    const a = await fetch(`${base}/tiles/14/11727/7505.png`);
    assert.equal(a.status, 200);
    assert.equal(await a.text(), 'PNG/14/11727/7505.png');
    assert.ok(fs.existsSync(path.join(tmp, '14', '11727', '7505.png')));
    const b = await fetch(`${base}/tiles/14/11727/7505.png`);
    assert.equal(b.status, 200);
    assert.equal(tileHits, 1, 'second view came from disk');
  });

  it('works with no internet for cached tiles; missing tiles fail fast and are not saved', async () => {
    tileDown = true;
    assert.equal((await fetch(`${base}/tiles/14/11727/7505.png`)).status, 200);
    assert.equal((await fetch(`${base}/tiles/14/11728/7505.png`)).status, 404);
    assert.ok(!fs.existsSync(path.join(tmp, '14', '11728', '7505.png')));
    process.env.TILES_OFFLINE = 'true';
    tileHits = 0;
    assert.equal((await fetch(`${base}/tiles/15/1/1.png`)).status, 404);
    assert.equal(tileHits, 0, 'offline mode never calls out');
    delete process.env.TILES_OFFLINE;
    tileDown = false;
  });

  it('rejects impossible tile coordinates', async () => {
    assert.equal((await fetch(`${base}/tiles/3/8/1.png`)).status, 400);
    assert.equal((await fetch(`${base}/tiles/25/1/1.png`)).status, 400);
    const sys = (await req('/api/system')).body;
    assert.ok(sys.tiles.cached >= 1);
  });
});
