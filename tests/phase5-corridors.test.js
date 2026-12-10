import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { generateCorridor, thin } from '../server/corridorGenerator.js';
import { getCorridor } from '../server/corridors.js';
import { resetAuth } from '../server/auth.js';

/**
 * Phase 5: on-demand corridor generator + admin API, with a fake OSRM server and a fake
 * Overpass response (no internet in tests).
 */
const ROUTE = Array.from({ length: 60 }, (_, i) => [18.45 - i * 0.002, 73.858 + i * 0.0001]);
const OVERPASS = {
  elements: [
    { type: 'node', id: 1, lat: ROUTE[10][0], lon: ROUTE[10][1] + 0.0004, tags: { amenity: 'fuel', name: 'Bharat Petroleum Katraj' } },
    { type: 'node', id: 2, lat: ROUTE[30][0], lon: ROUTE[30][1] + 0.0004, tags: { amenity: 'fuel', brand: 'Indian Oil' } },
    { type: 'node', id: 3, lat: ROUTE[45][0], lon: ROUTE[45][1] + 0.0005, tags: { amenity: 'hospital', name: 'Shivapur Rural Hospital' } },
    { type: 'node', id: 4, lat: ROUTE[20][0] + 0.3, lon: ROUTE[20][1], tags: { amenity: 'fuel', name: 'Far Away Pump' } },
  ],
};

describe('Phase 5: corridor generator + admin', () => {
  let osrm;
  let osrmUrl;
  let server;
  let base;
  let tmp;

  before(async () => {
    osrm = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ routes: [{ distance: 13500, geometry: { coordinates: ROUTE.map(([lat, lon]) => [lon, lat]) } }] }));
    });
    await new Promise((r) => osrm.listen(0, r));
    osrmUrl = `http://127.0.0.1:${osrm.address().port}`;

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-p5-'));
    fs.copyFileSync(path.resolve('data/road.json'), path.join(tmp, 'road.json'));
    fs.copyFileSync(path.resolve('data/landmarks.json'), path.join(tmp, 'landmarks.json'));
    const app = createApp({ dataDir: tmp });
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    osrm.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  afterEach(() => { delete process.env.AUTH_ENABLED; resetAuth(); });

  const spec = {
    name: 'NH48 Katraj Test', city: 'Pune', aliases: ['katraj', 'satara road'],
    from: { lat: ROUTE[0][0], lon: ROUTE[0][1], label: 'Katraj' },
    to: { lat: ROUTE[59][0], lon: ROUTE[59][1], label: 'Khed Shivapur' },
  };

  it('thins dense road geometry but keeps both ends', () => {
    const dense = Array.from({ length: 200 }, (_, i) => [17 + i * 0.00005, 78]);
    const out = thin(dense, 40);
    assert.ok(out.length < 50);
    assert.deepEqual(out[0], dense[0]);
    assert.deepEqual(out.at(-1), [Number(dense.at(-1)[0].toFixed(6)), 78]);
  });

  it('generates, saves and hot-loads a corridor; drops far-away landmarks', async () => {
    const steps = [];
    const r = await generateCorridor(spec, {
      dataDir: tmp, env: { OSRM_URL: osrmUrl }, overpass: async () => OVERPASS, progress: (m) => steps.push(m),
    });
    assert.equal(r.id, 'pune-nh48-katraj-test');
    assert.equal(r.roadSource, 'osrm');
    assert.equal(r.landmarks, 3, 'the pump 30 km away is dropped');
    assert.ok(steps.length >= 3);
    const meta = JSON.parse(fs.readFileSync(path.join(tmp, 'corridors', r.id, 'meta.json'), 'utf8'));
    assert.equal(meta.verified, false);
    const road = JSON.parse(fs.readFileSync(path.join(tmp, 'corridors', r.id, 'road.json'), 'utf8'));
    assert.equal(road.endA, 'Katraj side');
    assert.ok(getCorridor(r.id), 'available immediately, no restart');
  });

  it('the new corridor resolves callers right away (spoken road name → its landmarks)', async () => {
    const res = await fetch(`${base}/api/locate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Satara road second petrol pump', lang: 'en-IN' }),
    }).then((x) => x.json());
    assert.equal(res.route.corridor.name, 'NH48 Katraj Test');
    assert.ok(res.candidates.length > 0);
    assert.ok(res.candidates.every((c) => String(c.id).startsWith('node/')));
  });

  it('refuses corridors longer than 80 km', async () => {
    await assert.rejects(
      () => generateCorridor({ ...spec, to: { lat: 19.5, lon: 73.8 } }, { dataDir: tmp, env: { OSRM_URL: osrmUrl }, overpass: async () => OVERPASS }),
      /under 80 km/
    );
  });

  it('admin API: only admins can generate or verify; verify flips the flag', async () => {
    process.env.AUTH_ENABLED = 'true';
    const login = (role) => fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, pin: role === 'admin' ? '9900' : '1122' }),
    }).then((x) => x.json()).then((x) => x.token);
    const call = (p, token, body) => fetch(base + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    const disp = await login('dispatcher');
    const admin = await login('admin');
    assert.equal((await call('/api/admin/corridors', disp)).status, 403);
    assert.equal((await call('/api/admin/corridors', disp, spec)).status, 403);
    const list = await call('/api/admin/corridors', admin).then((x) => x.json());
    assert.ok(list.corridors.some((c) => c.id === 'pune-nh48-katraj-test' && c.verified === false));
    const v = await call('/api/admin/corridors/pune-nh48-katraj-test/verify', admin, { verified: true }).then((x) => x.json());
    assert.equal(v.corridor.verified, true);
    assert.equal((await call('/api/admin/corridors', admin, { name: 'x' })).status, 400);
  });
});
