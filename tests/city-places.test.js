/**
 * Any named place in the city, not only the 20 road stretches' landmark lists:
 * the offline city gazetteer (data/gazetteer, from `npm run fetch-gazetteer`), and
 * the caller's place kept apart from the incident place.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';

process.env.GEOCODER = 'local';
process.env.THIKANA_IGNORE_CORRIDORS = '';
process.env.THIKANA_GAZETTEER = '';
process.env.GROQ_API_KEY = '';

const haveGazetteer = fs.existsSync(new URL('../data/gazetteer/bengaluru.json', import.meta.url));
const { createApp } = await import('../server/index.js');
const { extractPlaceQueries } = await import('../server/geocode.js');

const dist = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
const TOLL = { lat: 12.8419, lon: 77.6755 }; // Electronic City toll booths (BETL elevated expressway)
const M5 = { lat: 12.84198, lon: 77.67682 }; // M5 ECity Mall

let srv;
let B;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const locate = async (text) => post('/api/resolve', { parsed: await post('/api/parse', { text, lang: 'en-IN' }) });
before(() => {
  srv = createApp().listen(0);
  B = `http://localhost:${srv.address().port}`;
});
after(() => srv?.close());

describe('caller place vs incident place', () => {
  it('splits "guard at M5 … accident near the toll gate"', () => {
    const q = extractPlaceQueries("Hello madam, I'm a security guard at M5 ECity Mall, Electronic City. There's been an accident near the Electronic City Toll Gate, on the opposite side of Hosur Road. I am calling from the mall.");
    assert.equal(q.incident, 'Electronic City Toll Gate');
    assert.equal(q.caller, 'M5 ECity Mall');
  });
  it('one place and no caller words: it is the incident place', () => {
    assert.deepEqual(extractPlaceQueries('accident near LIMS hospital'), { incident: 'LIMS hospital', caller: null });
  });
  it('"I am near Wipro Gate … just before the toll plaza": Wipro Gate stays the reference', () => {
    const q = extractPlaceQueries("Madam, I'm near Wipro Gate. Accident on the opposite side, just before the toll plaza, towards Bengaluru.");
    assert.equal(q.caller, 'Wipro Gate');
    assert.equal(q.incident, null);
  });
});

describe('city gazetteer (Bengaluru)', { skip: !haveGazetteer && 'run npm run fetch-gazetteer first' }, () => {
  it('security guard story: pin at the toll gate, caller at M5', async () => {
    const r = await locate("Hello madam, I'm a security guard at M5 ECity Mall, Electronic City. There's been an accident near the Electronic City Toll Gate, on the opposite side of Hosur Road. I am calling from the mall, but the accident is not at my location. I don't know the exact address. Please send an ambulance.");
    const top = r.candidates?.[0];
    assert.ok(top, 'no candidate');
    assert.ok(dist(top, TOLL) < 700, `pin ${top.name} is ${Math.round(dist(top, TOLL))} m from the toll gate`);
    assert.ok(r.callerPlace, 'caller place missing');
    assert.ok(dist(r.callerPlace, M5) < 200, `caller ${r.callerPlace.name}`);
    assert.equal(r.callerPlace.role, 'caller_position');
  });
  it('a place on no road list is still found offline (Funcity, Biocon)', async () => {
    for (const [text, name] of [['accident near Funcity', 'Funcity'], ['accident near Biocon office, Hosur Road', 'Biocon']]) {
      const r = await locate(text);
      assert.equal(r.candidates?.[0]?.name, name, text);
    }
  });
  it('"toll gate" prefers a toll booth over other "Electronic City" places', async () => {
    const r = await locate('Accident near the Electronic City Toll Gate');
    assert.match(r.candidates?.[0]?.type || '', /toll/);
  });
});
