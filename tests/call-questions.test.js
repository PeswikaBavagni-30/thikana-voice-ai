/**
 * Adaptive questions for ANY place: understand → ask only what is missing, one at a time,
 * at most 3 → every question accepts "I don't know" → read-back with what is unconfirmed.
 * Runs whole conversations through /api/resolve + /api/clarify on many cities' roads.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.GEOCODER = 'local';
process.env.THIKANA_IGNORE_CORRIDORS = '';
process.env.GROQ_API_KEY = '';

const { createApp } = await import('../server/index.js');
const { allCorridors } = await import('../server/corridors.js');
const { isDontKnow, matchDirection, nextCallQuestion, sideOfRoad, MAX_QUESTIONS } = await import('../server/callQuestions.js');

let srv;
let B;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
before(() => {
  srv = createApp().listen(0);
  B = `http://localhost:${srv.address().port}`;
});
after(() => srv?.close());

/** Plays a call: answer(question) returns the caller's reply. Returns every step. */
async function call(text, answer = () => "I don't know") {
  const parsed = await post('/api/parse', { text, lang: 'en-IN' });
  let r = await post('/api/resolve', { parsed });
  const asked = [];
  while (r.clarification?.needed && asked.length < 6) {
    const q = r.clarification;
    asked.push(q);
    r = await post('/api/clarify', {
      parsed: r.parsed || parsed, answers: r.answers, clarificationHistory: r.clarificationHistory,
      questionId: q.id, answer: answer(q), corridorId: r.route?.corridor?.id,
    });
  }
  return { asked, final: r };
}

describe('every question offers "I don\'t know"', () => {
  const lines = [
    'accident near Funcity',
    'There is an accident near Shamshabad bus stop',
    'accident near big tree on the road',
    'There is an accident near VHS hospital, towards Siruseri',
  ];
  for (const text of lines) {
    it(text, async () => {
      const { asked } = await call(text);
      for (const q of asked) assert.ok(q.options?.includes("I don't know"), `${q.id} has no "I don't know": ${JSON.stringify(q.options)}`);
    });
  }
});

describe('at most 3 questions, then a read-back', () => {
  for (const c of allCorridors()) {
    const lm = (c.landmarks || []).find((l) => l.name && !/^unnamed/i.test(l.name) && /hospital|school|temple|bus|junction/i.test(l.name));
    if (!lm) continue;
    it(`${c.id}: "accident near ${lm.name}"`, async () => {
      const { asked, final } = await call(`There is an accident near ${lm.name}`);
      assert.ok(asked.length <= MAX_QUESTIONS, `${asked.length} questions: ${asked.map((q) => q.id)}`);
      assert.ok(new Set(asked.map((q) => q.id)).size === asked.length, `a question was repeated: ${asked.map((q) => q.id)}`);
      assert.ok(final.candidates?.length, 'no candidate after the questions');
      assert.ok(!final.clarification?.needed, 'still asking after the limit');
    });
  }
});

describe('asks only what is missing', () => {
  it('caller said where they are → no "is it where you are" question', async () => {
    const { asked } = await call("I'm a security guard at M5 ECity Mall. There's been an accident near the Electronic City Toll Gate, on the opposite side of Hosur Road.");
    assert.ok(!asked.some((q) => q.id === 'same_place'), asked.map((q) => q.id).join());
  });
  it('direction already said → no direction question', async () => {
    const { asked } = await call('There is an accident near Shamshabad bus stop, towards Hyderabad');
    assert.ok(!asked.some((q) => /direction/.test(q.id)), asked.map((q) => q.id).join());
  });
  it('Wipro Gate story (anchor + direction + caller place) → no questions at all', async () => {
    const { asked, final } = await call("Madam, I'm near Wipro Gate. Accident on the opposite side, just before the toll plaza, towards Bengaluru.");
    assert.equal(asked.length, 0, asked.map((q) => q.id).join());
    assert.ok(final.candidates?.[0]?.anchorOffset);
  });
  it('nothing about the caller or direction → asks both, one at a time', async () => {
    const { asked } = await call('There is an accident near Shamshabad bus stop');
    const ids = asked.map((q) => q.id);
    assert.ok(ids.includes('same_place'), ids.join());
    assert.ok(ids.some((id) => /direction/.test(id)), ids.join());
  });
});

describe('answers are used, "I don\'t know" is recorded and never guessed', () => {
  it('"I don\'t know" to everything → read-back lists what is not confirmed', async () => {
    const { final } = await call('There is an accident near Shamshabad bus stop', () => "I don't know");
    assert.ok(final.unconfirmed?.includes('direction of travel'), JSON.stringify(final.unconfirmed));
    assert.ok(final.unconfirmed?.includes('whether the caller is at the incident spot'));
    assert.ok(!final.parsed?.direction, 'a direction was guessed');
  });
  it('Telugu "teliyadu" counts as I don\'t know', async () => {
    const { final } = await call('There is an accident near Shamshabad bus stop', () => 'teliyadu');
    assert.ok(final.unconfirmed?.length >= 1);
  });
  it('a direction answer in plain words is applied ("towards <road end>")', async () => {
    let end;
    const { final } = await call('There is an accident near Shamshabad bus stop', (q) => {
      if (/direction/.test(q.id)) { end = q.options[1]; return 'towards ' + end.replace(/ side$/, ''); }
      return /same_place/.test(q.id) ? 'A different place' : 'Bus stop';
    });
    assert.equal(final.parsed?.direction, end);
    assert.equal(final.answers?.samePlace, 'elsewhere');
    assert.ok(!final.unconfirmed?.length, JSON.stringify(final.unconfirmed));
  });
  it('works on another city\'s road (Chennai OMR)', async () => {
    const { asked, final } = await call('accident near VHS hospital', (q) => (/direction/.test(q.id) ? 'Siruseri' : 'Where I am'));
    assert.ok(asked.length <= MAX_QUESTIONS);
    if (asked.some((q) => /direction/.test(q.id))) assert.equal(final.parsed?.direction, 'Siruseri side');
  });
});

describe('helpers', () => {
  it('isDontKnow in several languages', () => {
    for (const a of ["I don't know", 'dont know', 'not sure', 'pata nahi', 'teliyadu', 'gottilla', 'theriyadhu', 'తెలియదు', 'पता नहीं']) assert.ok(isDontKnow(a), a);
    for (const a of ['Hyderabad side', 'yes', 'opposite side']) assert.ok(!isDontKnow(a), a);
  });
  it('matchDirection maps city words to the road end', () => {
    const road = { endA: 'Silk Board side', endB: 'Electronic City side' };
    assert.equal(matchDirection('towards Bengaluru', road), 'Silk Board side');
    assert.equal(matchDirection('Hosur', road), 'Electronic City side');
    assert.equal(matchDirection('somewhere', road), null);
  });
  it('sideOfRoad: left/right of the A→B line', () => {
    const road = { points: [[0, 0], [0, 1]] }; // heading east
    assert.equal(sideOfRoad(road, { lat: 0.001, lon: 0.5 }), 'left');
    assert.equal(sideOfRoad(road, { lat: -0.001, lon: 0.5 }), 'right');
  });
  it('no question once the limit is reached', () => {
    const q = nextCallQuestion({ text: 'accident near X', parsed: {}, candidates: [{ lat: 0, lon: 0, confidence: 0.2 }], road: { endA: 'A side', endB: 'B side' }, history: [{}, {}, {}, {}] });
    assert.equal(q, null);
  });
});

describe('before / after / right at the landmark', async () => {
  const { matchRelation, shiftAlongRoad } = await import('../server/callQuestions.js');
  it('understands the answer in several languages', () => {
    for (const [a, r] of [['Just before it', 'before'], ['konchem mundu', 'before'], ['thoda pehle', 'before'], ['after the gate', 'after'], ['taruvata', 'after'], ['baad mein', 'after'], ['Right at it', 'at'], ['akkade', 'at'], ['wahin', 'at']]) {
      assert.equal(matchRelation(a), r, a);
    }
    assert.equal(matchRelation('blue car'), null);
  });
  it('moves the pin against the traffic for "before" and with it for "after"', () => {
    const road = { endA: 'A side', endB: 'B side', points: [[0, 0], [0, 0.001], [0, 0.002], [0, 0.003], [0, 0.004]] };
    const lm = { lat: 0, lon: 0.002, name: 'Gate' };
    const before = shiftAlongRoad(lm, road, 'B side', 'before', 100); // traffic A→B (east): before = west
    const after = shiftAlongRoad(lm, road, 'B side', 'after', 100);
    assert.ok(before.lon < lm.lon && after.lon > lm.lon);
    assert.equal(shiftAlongRoad(lm, road, 'A side', 'before', 100).lon > lm.lon, true);
    assert.equal(shiftAlongRoad(lm, road, null, 'before').lon, lm.lon, 'no direction: no move');
    assert.match(before.name, /^just before Gate/);
  });
  it('is asked after the direction, and the answer moves the pin', async () => {
    const asked = [];
    const { final } = await call('There is an accident near Shamshabad bus stop', (q) => {
      asked.push(q.id);
      if (/direction/.test(q.id)) return q.options[0];
      if (q.id === 'incident_relation') return 'just before it';
      return 'A different place';
    });
    if (asked.includes('incident_relation')) {
      assert.ok(asked.indexOf('incident_relation') > asked.findIndex((id) => /direction/.test(id)));
      assert.equal(final.candidates[0].relationApplied, 'before');
    }
  });
});
