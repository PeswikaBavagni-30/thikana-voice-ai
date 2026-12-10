import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { extractPlaceQuery } from '../server/geocode.js';
import { resetDispatch } from '../server/dispatch.js';

/**
 * Phase 4: named-place lookup, location routing and corridor detection.
 * Uses a temp data dir: the real Hyderabad corridor + a small synthetic Bengaluru corridor.
 * Geocoder runs in "local" mode (tests/setup.mjs), so nothing goes to the internet.
 */
const BLR = {
  road: {
    name: 'Hosur Road Test',
    endA: 'Electronic City side',
    endB: 'Silk Board side',
    points: Array.from({ length: 40 }, (_, i) => [12.845 + i * 0.0018, 77.665 - i * 0.0011]),
  },
  meta: { name: 'Hosur Road Test', city: 'Bengaluru', aliases: ['hosur road', 'nh48 bengaluru'] },
};
BLR.landmarks = [
  { id: 'blr-1', name: 'Silk Board Junction', type: 'junction', lat: BLR.road.points[39][0], lon: BLR.road.points[39][1] },
  { id: 'blr-2', name: 'Indian Oil Bommanahalli', type: 'petrol_pump', lat: BLR.road.points[30][0], lon: BLR.road.points[30][1] + 0.0003 },
  { id: 'blr-3', name: 'HP Petrol Bunk Hongasandra', type: 'petrol_pump', lat: BLR.road.points[20][0], lon: BLR.road.points[20][1] + 0.0003 },
  { id: 'blr-4', name: 'Sparsh Hospital Bommasandra', type: 'hospital', lat: BLR.road.points[10][0], lon: BLR.road.points[10][1] + 0.0004 },
  { id: 'blr-5', name: 'Narayana Health City', type: 'hospital', lat: BLR.road.points[5][0], lon: BLR.road.points[5][1] + 0.0004 },
];

describe('Phase 4: geocoder, router, corridor detection', () => {
  let server;
  let base;
  let tmp;
  const post = (p, body) =>
    fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-p4-'));
    const src = path.resolve('data');
    fs.copyFileSync(path.join(src, 'road.json'), path.join(tmp, 'road.json'));
    fs.copyFileSync(path.join(src, 'landmarks.json'), path.join(tmp, 'landmarks.json'));
    const dir = path.join(tmp, 'corridors', 'hosur-road-test');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'road.json'), JSON.stringify(BLR.road));
    fs.writeFileSync(path.join(dir, 'landmarks.json'), JSON.stringify(BLR.landmarks));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(BLR.meta));
    const app = createApp({ dataDir: tmp });
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    resetDispatch();
  });

  it('extracts place names and ignores pure landmark-category descriptions', () => {
    assert.equal(extractPlaceQuery('I am at Silk Board junction'), 'Silk Board junction');
    assert.equal(extractPlaceQuery('Forum mall Koramangala ke paas'), 'Forum mall Koramangala');
    assert.equal(extractPlaceQuery('near LIMS hospital please help'), 'LIMS hospital');
    assert.equal(extractPlaceQuery('Hyderabad side doosre petrol pump ke paas'), null);
    assert.equal(extractPlaceQuery('mandir ke paas'), null);
    assert.equal(extractPlaceQuery('umm hello haan'), null);
  });

  it('lists both corridors', async () => {
    const { corridors } = await fetch(`${base}/api/corridors`).then((r) => r.json());
    assert.equal(corridors.length, 2);
    assert.ok(corridors.some((c) => c.city === 'Bengaluru'));
  });

  it('named place: finds Silk Board on the Bengaluru corridor', async () => {
    const r = (await post('/api/locate', { text: 'I am at Silk Board junction', lang: 'en-IN' })).body;
    assert.ok(['named', 'both'].includes(r.route.mode));
    assert.equal(r.route.corridor.name, 'Hosur Road Test');
    assert.equal(r.route.corridor.method, 'place');
    assert.equal(r.places[0].name, 'Silk Board Junction');
  });

  it('road named by the caller selects the corridor; relative landmarks resolve on it', async () => {
    const r = (await post('/api/locate', { text: 'Hosur road second petrol pump', lang: 'en-IN' })).body;
    assert.equal(r.route.mode, 'relative');
    assert.equal(r.route.corridor.method, 'named_road');
    assert.ok(r.candidates.every((c) => String(c.id).startsWith('blr-')), 'candidates come from the Bengaluru corridor');
  });

  it('caller GPS picks the corridor', async () => {
    const [lat, lon] = BLR.road.points[15];
    const r = (await post('/api/locate', { text: 'petrol pump ke paas', lang: 'hi-IN', phoneLocation: { lat, lon } })).body;
    assert.equal(r.route.corridor.method, 'gps');
    assert.equal(r.route.corridor.name, 'Hosur Road Test');
  });

  it('relative landmark with no road clue: corridor unknown, so Thikana must ask', async () => {
    const r = (await post('/api/locate', { text: 'second petrol pump ke paas', lang: 'hi-IN' })).body;
    assert.equal(r.route.corridor, null);
    assert.equal(r.route.needsCorridor, true);
  });

  it('console /api/resolve offers a named place when the corridor has nothing, and it can be dispatched', async () => {
    const r = (await post('/api/resolve', { text: 'near Sparsh Hospital', lang: 'en-IN' })).body;
    assert.equal(r.route.corridor.name, 'Hosur Road Test');
    assert.ok(r.candidates.length > 0);
    assert.equal(r.insufficientEvidence, false);
    const job = await post('/api/dispatch/jobs', { unitId: 'AMB-01', destination: { id: r.candidates[0].id } });
    assert.equal(job.status, 201, JSON.stringify(job.body));
  });

  it('an ambiguous place name in two cities does not silently pick a corridor', async () => {
    const r = (await post('/api/locate', { text: 'near Narayana', lang: 'en-IN' })).body;
    const corridorsHit = new Set(r.places.map((p) => p.corridorId));
    assert.ok(corridorsHit.size > 1, 'fixture: "Narayana" exists in both cities');
    assert.equal(r.route.corridor, null);
    assert.ok(r.candidates.length >= 2, 'dispatcher sees every match');
  });

  it('phone call: asks which highway when the corridor is unknown, then resolves on the answer', async () => {
    const form = (f) => fetch(`${base}/telephony/turn`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid: 'CA-p4', From: '+910004', ...f }),
    }).then((x) => x.text());
    await fetch(`${base}/telephony/voice`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ CallSid: 'CA-p4' }) });
    await fetch(`${base}/telephony/lang`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ CallSid: 'CA-p4', Digits: '0' }) });
    await form({ SpeechResult: 'second petrol pump near' });
    const ask = await form({ SpeechResult: 'yes' });
    assert.match(ask, /Which highway or town/);
    const next = await form({ SpeechResult: 'hosur road' });
    assert.doesNotMatch(next, /Which highway or town/);
    const call = (await fetch(`${base}/api/live-calls`).then((x) => x.json())).calls.find((c) => c.id === 'CA-p4');
    assert.equal(call.corridorId, 'hosur-road-test');
  });

  it('phone call: a named place alone ("Silk Board junction") goes straight to confirmation', async () => {
    const body = (f) => new URLSearchParams({ CallSid: 'CA-p4b', ...f });
    const h = { 'Content-Type': 'application/x-www-form-urlencoded' };
    await fetch(`${base}/telephony/voice`, { method: 'POST', headers: h, body: body({}) });
    await fetch(`${base}/telephony/lang`, { method: 'POST', headers: h, body: body({ Digits: '0' }) });
    const r1 = await fetch(`${base}/telephony/turn`, { method: 'POST', headers: h, body: body({ SpeechResult: 'I am at Forum Silk Board' }) }).then((x) => x.text());
    assert.match(r1, /Silk Board Junction/);
  });
});
