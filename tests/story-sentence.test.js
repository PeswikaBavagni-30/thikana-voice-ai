import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { anchorOffsetCandidate, parseAnchorClause } from '../server/anchorOffset.js';
import { extractPlaceQuery } from '../server/geocode.js';
import { distanceMeters } from '../server/resolver.js';
import { directionPatternsForLabel } from '../client/src/voice/places.js';
import { buildDriverDirections } from '../client/src/components/bottomBar.js';

/** The pitch-deck caller sentence: opposite side, just before the toll plaza, towards Bengaluru. */
const STORY =
  "Madam, I’m near Wipro Gate. There’s been an accident on the opposite side of the highway. I can see the accident, but I don’t know the exact location. It’s just before the toll plaza, towards Bengaluru. Please send help!";

// Points run Silk Board (north) → Electronic City (south), like the real Hosur Road data.
const corridor = {
  id: 'hosur-test',
  name: 'Hosur Road',
  city: 'Bengaluru',
  road: {
    name: 'Hosur Road',
    endA: 'Silk Board side',
    endB: 'Electronic City side',
    points: Array.from({ length: 30 }, (_, i) => [12.917 - i * 0.0025, 77.623 + i * 0.0013]),
  },
  landmarks: [
    { id: 'toll', name: 'SBI Toll Plaza', type: 'junction', lat: 12.857, lon: 77.6542 },
    { id: 'wipro', name: 'Wipro Gate', type: 'bus_stop', lat: 12.8545, lon: 77.6555 },
  ],
};

describe('story sentence', () => {
  it('extracts only "Wipro Gate" as the place query', () => {
    assert.equal(extractPlaceQuery(STORY), 'Wipro Gate');
  });

  it('reads "towards Bengaluru" as the Silk Board end', () => {
    assert.ok(directionPatternsForLabel('Silk Board side').includes('towards bengaluru'));
  });

  it('parses the before clause and the opposite side', () => {
    const c = parseAnchorClause(STORY);
    assert.equal(c.relation, 'before');
    assert.equal(c.close, true);
    assert.equal(c.phrase, 'toll plaza');
    assert.equal(c.oppositeSide, true);
  });

  it('places the estimate ~150 m before the toll plaza on the Bengaluru-bound side', () => {
    const cand = anchorOffsetCandidate({ text: STORY, corridor, direction: 'Silk Board side', near: corridor.landmarks[1] });
    assert.ok(cand);
    assert.equal(cand.anchorOffset.anchorName, 'SBI Toll Plaza');
    const toll = corridor.landmarks[0];
    assert.ok(Math.abs(distanceMeters(cand, toll) - 150) < 10);
    // Bengaluru-bound traffic comes from the south, so "before" the toll is south of it.
    assert.ok(cand.lat < toll.lat);
    assert.match(cand.carriageway, /Silk Board \/ Bengaluru-bound/);
    assert.ok(cand.evidence.some((e) => /opposite side/.test(e)));
  });

  it('"after" towards Electronic City lands on the far side', () => {
    const cand = anchorOffsetCandidate({ text: 'just after the toll plaza', corridor, direction: 'Electronic City side' });
    assert.ok(cand.lat < corridor.landmarks[0].lat);
    const before = anchorOffsetCandidate({ text: 'just before the toll plaza', corridor, direction: 'Electronic City side' });
    assert.ok(before.lat > corridor.landmarks[0].lat);
  });

  it('returns null without a direction or a matching anchor', () => {
    assert.equal(anchorOffsetCandidate({ text: STORY, corridor, direction: null }), null);
    assert.equal(anchorOffsetCandidate({ text: 'just before the zoo', corridor, direction: 'Silk Board side' }), null);
  });

  it('directions use the candidate road, not the loaded flyover', () => {
    const cand = anchorOffsetCandidate({ text: STORY, corridor, direction: 'Silk Board side' });
    const text = buildDriverDirections({
      parsed: { direction: 'Hyderabad side' },
      candidate: cand,
      road: { name: 'Dr.Manmohan Singh Flyover', endA: 'Hyderabad side', endB: 'Bengaluru side' },
    });
    assert.match(text, /Hosur Road/);
    assert.doesNotMatch(text, /Hyderabad|Flyover/);
  });
});
