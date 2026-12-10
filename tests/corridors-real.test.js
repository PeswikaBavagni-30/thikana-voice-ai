/**
 * Every loaded road stretch, with realistic sentences (Part C, item 10).
 * For each corridor: a named roadside landmark + "towards <end>", in both directions.
 * Checks the road chosen, the pin (on that landmark), the direction, and that the driver
 * directions name THIS road (never the default flyover's labels).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.GEOCODER = 'local';
process.env.THIKANA_IGNORE_CORRIDORS = ''; // this file needs the real city corridors

const { createApp } = await import('../server/index.js');
const { allCorridors } = await import('../server/corridors.js');
const { buildDriverDirections } = await import('../client/src/components/bottomBar.js');

const dist = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));

/** A landmark a caller would really name: roadside, a proper name, not an OSM route label. */
function pickLandmark(c) {
  const ok = (c.landmarks || []).filter((l) => l.name && !/^unnamed/i.test(l.name) && !/\sto\s/i.test(l.name)
    && ['roadside', 'roadside_extended', undefined].includes(l.relevanceClass)
    && l.name.split(/\s+/).some((w) => w.length >= 4));
  return ok.find((l) => /hospital|school|temple|college|metro|bus|junction/i.test(l.name)) || ok[0];
}

let srv;
let B;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());

before(async () => {
  srv = createApp().listen(0);
  B = `http://localhost:${srv.address().port}`;
});
after(() => srv?.close());

describe('every road stretch, real sentences', () => {
  it('has the city corridors loaded', () => {
    assert.ok(allCorridors().length >= 20, `only ${allCorridors().length} corridors`);
  });

  for (const c of allCorridors()) {
    for (const end of ['endB', 'endA']) {
      it(`${c.id} · near a landmark, towards ${c.road?.[end]}`, async () => {
        const lm = pickLandmark(c);
        assert.ok(lm, 'no usable landmark');
        const town = c.road[end].replace(/\s+side$/i, '');
        const text = `There is an accident near ${lm.name}, towards ${town}. Please send help`;
        const parsed = await post('/api/parse', { text, lang: 'en-IN' });
        const r = await post('/api/resolve', { parsed });
        const top = r.candidates?.[0];
        assert.equal(r.route?.corridor?.id, c.id, `road chosen: ${r.route?.corridor?.id}`);
        assert.ok(top, 'no candidate');
        assert.ok(top.name === lm.name || dist(top, lm) < 600, `pin ${top.name} is ${Math.round(dist(top, lm))} m from ${lm.name}`);
        assert.equal(r.parsed?.direction, c.road[end], `direction: ${r.parsed?.direction}`);
        const dirs = buildDriverDirections({ parsed: r.parsed, candidate: top, road: c.road });
        assert.ok(dirs.includes(c.road.name) || dirs.includes(c.name), `directions: ${dirs}`);
        if (c.id !== 'dr-manmohan-singh-flyover') assert.doesNotMatch(dirs, /Hyderabad side|Bengaluru side/);
      });
    }
  }
});
