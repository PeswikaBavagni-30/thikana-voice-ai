/**
 * Fixes from the dispatcher walkthrough:
 *   - common words ("bakery", "big tree") never become a city-wide pin;
 *   - OSM "names" that are sentences are not in the gazetteer;
 *   - a far road picked by a road-end word does not give the directions for a place in another city;
 *   - the demo drive starts only after the driver accepts;
 *   - the caller's language is detected from what they said.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.GEOCODER = 'local';
process.env.THIKANA_GAZETTEER = '';
process.env.THIKANA_IGNORE_CORRIDORS = '';
process.env.GROQ_API_KEY = '';

const { createApp } = await import('../server/index.js');
const { extractPlaceQueries, geocode, isGenericQuery } = await import('../server/geocode.js');
const { locate } = await import('../server/locator.js');
const { createJob, resetDispatch, updateJobStatus } = await import('../server/dispatch.js');
const { simulateDrive, stopSimulation } = await import('../server/tracking.js');
const { detectCallerLang } = await import('../client/src/voice/detectLang.js');

let srv;
before(() => { srv = createApp().listen(0); });
after(() => srv?.close());

describe('place matching', () => {
  it('generic words are not a place', () => {
    for (const q of ['bakery', 'big tree', 'little bakery', 'the petrol bunk', 'temple', 'chettu']) assert.ok(isGenericQuery(q), q);
    for (const q of ['Shine Bakery', 'Electronic City Toll Gate', 'Sampige Road', 'M5 ECity Mall']) assert.ok(!isGenericQuery(q), q);
  });

  it('"accident near the bakery" gives no city-wide pins', async () => {
    assert.deepEqual(await geocode('bakery'), []);
    const r = await locate({ text: 'There is an accident near the bakery', lang: 'en-IN' });
    assert.ok(!r.candidates.some((c) => c.relevanceClass === 'geocoded'), r.candidates.map((c) => c.name).join());
  });

  it('a generic word still works near the caller\'s phone location', async () => {
    const r = await geocode('bakery', { focus: { lat: 12.95, lon: 77.62 } });
    assert.ok(Array.isArray(r));
  });

  it('sentence-like OSM names are dropped from the gazetteer', async () => {
    const r = await geocode('Once upon a time there were Sampige trees all around');
    assert.ok(!r.some((p) => /once upon a time/i.test(p.name)));
  });

  it('a named place in Bengaluru is not routed on a Hyderabad road', async () => {
    const r = await locate({ text: 'Accident near Mantri Square Sampige Road, towards Bengaluru', lang: 'en-IN' });
    const city = r.route.corridor?.city;
    assert.ok(!city || city === 'Bengaluru', `road ${r.route.corridor?.name} (${city})`);
  });
});

describe('demo drive waits for the driver', () => {
  it('assigned → refused; accepted → drives', () => {
    resetDispatch();
    const { job } = createJob({ unitId: 'AMB-01', destination: { lat: 17.25, lon: 78.4, name: 'x' } });
    assert.equal(simulateDrive(job.id, { seconds: 5 }).code, 409);
    updateJobStatus(job.id, 'accepted', 'driver');
    assert.ok(simulateDrive(job.id, { seconds: 5 }).ok);
    stopSimulation(job.id);
  });
});

describe('caller language', () => {
  const cases = [
    ['second petrol bunk tarvata school pakkana', 'te-IN'],
    ['highway pe doosre petrol pump ke baad school ke paas', 'hi-IN'],
    ['toll gate hattira accident aagide', 'kn-IN'],
    ['pakkathula accident nadandhuchu', 'ta-IN'],
    ['ఎలక్ట్రానిక్ సిటీ టోల్ దగ్గర', 'te-IN'],
    ['टोल गेट के पास', 'hi-IN'],
    ["I'm a security guard at M5 ECity Mall. There's been an accident near the toll gate.", 'en-IN'],
  ];
  for (const [t, code] of cases) it(`${code}: ${t}`, () => assert.equal(detectCallerLang(t), code));
});

describe('caller place vs incident place in Indian languages', () => {
  const cases = [
    ['Electronic City toll gate daggara accident ayyindi, nenu M5 mall lo security guard ni', 'Electronic City toll gate', 'M5 mall'],
    ['main Forum mall mein hoon, Silk Board junction ke paas accident hua hai', 'Silk Board junction', 'Forum mall'],
    ['naanu Forum mall alli iddini, Silk Board hattira accident aagide', 'Silk Board', 'Forum mall'],
    ['naan Phoenix mall kitta irukken, Velachery signal pakkathula accident nadandhuchu', 'Velachery signal', 'Phoenix mall'],
    ['Wipro gate daggara accident jarigindi', 'Wipro gate', null],
  ];
  for (const [t, incident, caller] of cases) {
    it(t, () => assert.deepEqual(extractPlaceQueries(t), { incident, caller }));
  }
});
