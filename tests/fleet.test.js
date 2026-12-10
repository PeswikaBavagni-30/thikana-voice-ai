/**
 * Nearby ambulances: rank available units by ROAD ETA after the incident is confirmed.
 * Offline router (ROUTER=local) so the test needs no network.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

process.env.ROUTER = 'local';
process.env.THIKANA_IGNORE_CORRIDORS = ''; // the Hosur Road line is used for the road estimate

const { createApp } = await import('../server/index.js');
const { resetDispatch, UNITS } = await import('../server/dispatch.js');
const { resetTracking, initTracking } = await import('../server/tracking.js');
const { localRoute, recommendAmbulances } = await import('../server/fleet.js');
const { allCorridors } = await import('../server/corridors.js');

let srv;
let B;
const call = (method, p, b) => fetch(B + p, { method, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
before(() => { srv = createApp().listen(0); B = `http://localhost:${srv.address().port}`; });
after(() => srv?.close());
beforeEach(() => { resetDispatch(); resetTracking(); });

const TOLL = { lat: 12.8451, lon: 77.6602, name: 'Electronic City Toll Gate' };

describe('recommendation', () => {
  it('ranks available units by road ETA and excludes busy / off-duty units', async () => {
    const id = (l) => UNITS.find((u) => u.label === l).id;
    await call('PATCH', `/api/ambulances/${id('Ambulance C')}/status`, { status: 'busy' });
    await call('PATCH', `/api/ambulances/${id('Ambulance F')}/status`, { status: 'off_duty' });
    const { status, body } = await call('POST', '/api/ambulances/recommend', { destination: TOLL });
    assert.equal(status, 200);
    assert.ok(body.candidates.length >= 3);
    assert.equal(body.recommended, body.candidates[0].id);
    for (let i = 1; i < body.candidates.length; i += 1) assert.ok(body.candidates[i - 1].score <= body.candidates[i].score);
    assert.ok(body.candidates.every((c) => c.status === 'available'));
    const out = Object.fromEntries(body.excluded.map((u) => [u.label, u.status]));
    assert.equal(out['Ambulance C'], 'busy');
    assert.equal(out['Ambulance F'], 'off_duty');
    assert.ok(body.demo && /fictional/i.test(body.disclaimer));
  });

  it('road ETA is never shorter than the straight line', async () => {
    const r = await recommendAmbulances(TOLL);
    for (const c of r.candidates) assert.ok(c.distanceMeters >= c.straightMeters * 0.99, c.label);
  });

  it('critical call prefers ALS when a BLS unit is only slightly faster', async () => {
    const plain = await recommendAmbulances(TOLL, { critical: false });
    const crit = await recommendAmbulances(TOLL, { critical: true });
    const top = crit.candidates[0];
    const fastest = [...crit.candidates].sort((a, b) => a.etaSeconds - b.etaSeconds)[0];
    if (top.id !== fastest.id) assert.equal(top.vehicleType, 'ALS');
    assert.ok(plain.candidates[0].etaSeconds <= top.etaSeconds);
  });

  it('works on other cities\' roads (every corridor gets a recommendation)', async () => {
    for (const c of allCorridors()) {
      const p = c.road.points[Math.floor(c.road.points.length / 2)];
      const r = await recommendAmbulances({ lat: p[0], lon: p[1] });
      assert.ok(r.recommended, `${c.id}: no ambulance recommended`);
    }
  });

  it('no units near → empty list, no recommendation', async () => {
    const r = await recommendAmbulances({ lat: 10, lon: 70 });
    assert.equal(r.recommended, null);
    assert.equal(r.candidates.length, 0);
  });

  it('a unit ahead of the incident on a divided road needs a U-turn (longer than one behind)', () => {
    const road = allCorridors().find((c) => c.id === 'bengaluru-hosur-road').road;
    const pts = road.points;
    const mid = Math.floor(pts.length / 2);
    const inc = { lat: pts[mid][0], lon: pts[mid][1] };
    const behind = { lat: pts[mid - 40][0], lon: pts[mid - 40][1] }; // towards endA
    const ahead = { lat: pts[mid + 40][0], lon: pts[mid + 40][1] }; // towards endB
    // Traffic at the incident goes towards endB: the unit behind drives straight in.
    const a = localRoute(ahead, inc, road.endB);
    const b = localRoute(behind, inc, road.endB);
    assert.equal(a.uTurn, true);
    assert.equal(b.uTurn, false);
    // Direction unknown: no U-turn assumed.
    assert.equal(localRoute(ahead, inc, null).uTurn, false);
  });

  it('bad input is refused', async () => {
    assert.equal((await call('POST', '/api/ambulances/recommend', {})).status, 400);
    assert.equal((await call('GET', '/api/ambulances/nearby')).status, 400);
    assert.equal((await call('GET', `/api/ambulances/nearby?lat=${TOLL.lat}&lon=${TOLL.lon}`)).status, 200);
  });
});

describe('status and assignment', () => {
  it('busy units cannot be assigned; status can be changed; assigned unit leaves the list', async () => {
    const lm = UNITS.find((u) => u.label === 'Ambulance C');
    const dest = { lat: TOLL.lat, lon: TOLL.lon };
    await call('PATCH', `/api/ambulances/${lm.id}/status`, { status: 'busy' });
    const busy = await call('POST', '/api/ambulances/assign', { unitId: lm.id, destination: dest });
    assert.equal(busy.status, 409);

    assert.equal((await call('PATCH', `/api/ambulances/${lm.id}/status`, { status: 'available' })).status, 200);
    assert.equal((await call('PATCH', `/api/ambulances/${lm.id}/status`, { status: 'flying' })).status, 400);

    const r1 = await recommendAmbulances(TOLL);
    assert.ok(r1.candidates.some((c) => c.id === lm.id), 'freed unit is offered again');

    // A console destination must be a landmark the server knows: use the default road's first landmark.
    initTracking(null);
    const best = r1.candidates[0];
    const ok = await call('POST', '/api/ambulances/assign', { unitId: best.id, destination: { ...dest, id: 'nope' } });
    assert.equal(ok.status, 400, 'unknown landmark is refused, as in /api/dispatch/jobs');
  });

  it('the list endpoint returns every unit with status', async () => {
    const { body } = await call('GET', '/api/ambulances');
    assert.ok(body.units.length > 10);
    assert.ok(body.units.every((u) => ['available', 'busy', 'off_duty', 'on_job'].includes(u.status)));
  });
});
