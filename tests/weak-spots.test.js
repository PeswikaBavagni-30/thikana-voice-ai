import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { brandOf, brandsAmong } from '../server/brands.js';
import { chooseClarification } from '../server/clarify.js';
import { resetDispatch } from '../server/dispatch.js';

/**
 * Hardening of the known weak spots:
 *   1. vague "near the petrol pump" on a road full of pumps → ask the company on the sign
 *   2. a place name that exists in two cities → ask which one, never pick silently
 *   3. a distinctive name in the first sentence counts ("GST road Tambaram bus stop")
 * Two small synthetic corridors in a temp data dir; geocoder is local-only.
 */
const line = (lat0, lon0, dLat, dLon, n = 40) => Array.from({ length: n }, (_, i) => [lat0 + i * dLat, lon0 + i * dLon]);
const BLR = {
  meta: { name: 'Pump Road Test', city: 'Bengaluru', aliases: ['pump road'] },
  road: { name: 'Pump Road Test', endA: 'Hosur side', endB: 'Silk Board side', points: line(12.845, 77.665, 0.0018, -0.0011) },
};
BLR.landmarks = [
  ['p1', 'Indian Oil', 5], ['p2', 'HP', 10], ['p3', 'Bharat Petroleum', 15], ['p4', 'Indian Oil', 20],
  ['p5', 'HP', 25], ['p6', 'Unnamed Petrol Pump', 30], ['p7', 'Bharat Petroleum', 35],
].map(([id, name, i]) => ({ id, name, type: 'petrol_pump', lat: BLR.road.points[i][0], lon: BLR.road.points[i][1] + 0.0003 }))
  .concat([{ id: 'h1', name: 'Lotus Heart Centre', type: 'hospital', lat: BLR.road.points[12][0], lon: BLR.road.points[12][1] + 0.0004 }]);
const MAA = {
  meta: { name: 'Temple Road Test', city: 'Chennai', aliases: ['temple road'] },
  road: { name: 'Temple Road Test', endA: 'Guindy side', endB: 'Tambaram side', points: line(12.925, 80.117, 0.002, 0.0024) },
};
MAA.landmarks = [
  { id: 'm1', name: 'Lotus Heart Centre', type: 'hospital', lat: MAA.road.points[8][0], lon: MAA.road.points[8][1] + 0.0004 },
  { id: 'm2', name: 'Tambaram MTC Terminus', type: 'bus_stop', lat: MAA.road.points[3][0], lon: MAA.road.points[3][1] + 0.0003 },
  { id: 'm3', name: 'Guindy', type: 'bus_stop', lat: MAA.road.points[30][0], lon: MAA.road.points[30][1] + 0.0003 },
];

describe('Weak spots: pump brands, same-name places, names in the first sentence', () => {
  let server;
  let base;
  let tmp;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  /** Plays a web call: first sentence, then fixed replies (stops when the call ends). */
  async function call(first, replies = []) {
    const s = (await post('/api/caller/start', { lang: 'en-IN' })).body;
    let o = (await post('/api/caller/turn', { callId: s.callId, token: s.token, text: first })).body;
    const seen = [o];
    for (const r of replies) {
      if (o.end) break;
      o = (await post('/api/caller/turn', { callId: s.callId, token: s.token, text: r })).body;
      seen.push(o);
    }
    const live = await fetch(`${base}/api/live-calls`).then((x) => x.json());
    return { seen, last: o, call: live.calls.find((c) => c.id === s.callId) };
  }

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-weak-'));
    fs.copyFileSync(path.resolve('data/road.json'), path.join(tmp, 'road.json'));
    fs.copyFileSync(path.resolve('data/landmarks.json'), path.join(tmp, 'landmarks.json'));
    for (const [id, c] of [['pump-road-test', BLR], ['temple-road-test', MAA]]) {
      const dir = path.join(tmp, 'corridors', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'road.json'), JSON.stringify(c.road));
      fs.writeFileSync(path.join(dir, 'landmarks.json'), JSON.stringify(c.landmarks));
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(c.meta));
    }
    const app = createApp({ dataDir: tmp });
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    resetDispatch();
  });

  it('reads fuel brands from pump names and from what callers say', () => {
    assert.equal(brandOf('Indian Oil Petrol Pump'), 'Indian Oil');
    assert.equal(brandOf('IOCL Bommanahalli'), 'Indian Oil');
    assert.equal(brandOf('HPCL - Swapna Filling Station'), 'HP');
    assert.equal(brandOf('Hindustan Petroleum'), 'HP');
    assert.equal(brandOf('HP wala pump'), 'HP');
    assert.equal(brandOf('BP'), 'Bharat Petroleum');
    assert.equal(brandOf('Jio-bp Mobility Station'), 'Reliance / Jio-bp');
    assert.equal(brandOf('Unnamed Petrol Pump'), null);
    assert.equal(brandOf('hospital'), null);
    assert.deepEqual(brandsAmong([{ name: 'HP' }, { name: 'Indian Oil' }, { name: 'HPCL' }, { name: 'Unnamed Petrol Pump' }]), ['HP', 'Indian Oil']);
  });

  it('never asks "HP or Hindustan Petroleum?": same company, not a real choice', () => {
    const c = chooseClarification({
      parsed: { landmarks: [{ type: 'petrol_pump' }] },
      candidates: [
        { id: 'a', name: 'HP', type: 'petrol_pump', confidence: 0.4, relevanceClass: 'roadside' },
        { id: 'b', name: 'Hindustan Petroleum', type: 'petrol_pump', confidence: 0.35, relevanceClass: 'roadside' },
      ],
      answers: { direction: 'x' }, askedIds: [], labels: {}, pumpBrands: ['HP'],
    });
    assert.notEqual(c.id, 'specific_landmark');
    assert.notEqual(c.id, 'pump_brand', 'one brand only: nothing to ask');
  });

  it('vague "near the petrol pump": asks the company on the sign, then keeps only that brand', async () => {
    const { seen, call: c } = await call('accident on pump road near the petrol pump', ['yes', 'Silk Board side', 'HP wala']);
    const ask = seen.find((o) => /Which company is the petrol pump/.test(o.prompt || ''));
    assert.ok(ask, `brand question asked; got: ${seen.map((o) => o.prompt).join(' | ')}`);
    assert.ok(ask.options.includes('HP') && ask.options.includes('Indian Oil') && ask.options.includes("don't know"));
    const pumps = (c.candidates || []).filter((x) => x.type === 'petrol_pump');
    assert.ok(pumps.length > 0);
    assert.ok(pumps.every((x) => brandOf(x.name) === 'HP' || brandOf(x.name) === null), `only HP pumps left: ${pumps.map((x) => x.name)}`);
  });

  it('"don\'t know" the brand: carries on without filtering', async () => {
    const { seen, call: c } = await call('accident on pump road near the petrol pump', ['yes', 'Silk Board side', "don't know"]);
    assert.ok(seen.some((o) => /Which company/.test(o.prompt || '')));
    assert.equal(c.answers.pumpBrand, undefined);
    assert.ok(c.status === 'active' || c.status === 'pending_dispatcher' || c.status === 'needs_dispatcher');
  });

  it('a name in two cities: asks which one, labelled by road and city, and uses the answer', async () => {
    const { seen, call: c } = await call('accident near Lotus Heart Centre', ['the chennai one', 'yes']);
    const ask = seen[0];
    assert.equal(ask.step, 'clarify');
    assert.match(ask.prompt, /I found 2 places with that name/);
    assert.deepEqual([...ask.options].sort(), ['Lotus Heart Centre (Pump Road Test, Bengaluru)', 'Lotus Heart Centre (Temple Road Test, Chennai)']);
    assert.equal(c.status, 'pending_dispatcher');
    assert.equal(c.pendingCandidate.corridorId, 'temple-road-test', '"the chennai one" picked Chennai, not the first option');
    assert.equal(c.corridorId, 'temple-road-test');
  });

  it('caller says "no" to one of them: offers the other place next', async () => {
    const { seen } = await call('near Lotus Heart Centre', ['first', 'no']);
    const confirms = seen.filter((o) => o.step === 'confirm');
    assert.equal(confirms.length, 2, 'two different confirm prompts');
  });

  it('an answer that matches no option goes to the dispatcher instead of guessing', async () => {
    const { last, call: c } = await call('near Lotus Heart Centre', ['the blue building']);
    assert.equal(last.end, true);
    assert.equal(c.status, 'needs_dispatcher');
    assert.equal(c.candidates.length, 2, 'dispatcher sees both places');
  });

  it('a distinctive name in the first sentence counts: "temple road tambaram bus stop"', async () => {
    const { seen, call: c } = await call('temple road tambaram bus stop', ['yes', 'Tambaram side', 'yes', 'yes']);
    assert.equal(c.candidates[0].name, 'Tambaram MTC Terminus', seen.map((o) => o.prompt).join(' | '));
  });

  it('direction words never count as a named landmark ("Hyderabad side" ≠ "Hyderabad Public School")', async () => {
    const r = await post('/api/resolve', { text: 'Hyderabad side doosre petrol pump ke paas', lang: 'hi-IN' });
    assert.equal(r.body.candidates[0].type, 'petrol_pump');
    assert.ok(!r.body.candidates[0].matchedClues?.some((m) => /caller named/.test(m)));
  });
});
