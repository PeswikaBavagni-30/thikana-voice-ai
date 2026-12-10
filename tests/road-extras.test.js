import test from 'node:test';
import assert from 'node:assert/strict';
import { roadExtrasAt } from '../server/roadExtras.js';
import { readExtraAnswer, alreadySaid, extrasPhrase, extrasForDispatch } from '../client/src/voice/roadExtras.js';

test('E-City toll: flyover then toll, at most 2', () => {
  const t = roadExtrasAt({ lat: 12.84193, lon: 77.67549 }).map((e) => e.type);
  assert.deepEqual(t, ['flyover', 'toll']);
});

test('HSR colony road: no extras', () => {
  assert.equal(roadExtrasAt({ lat: 12.9081, lon: 77.6476 }).length, 0);
});

test('answers are read in English and Telugu, "I don\'t know" gives null', () => {
  assert.equal(readExtraAnswer({ type: 'flyover' }, 'on the road below'), 'below');
  assert.equal(readExtraAnswer({ type: 'flyover' }, 'flyover meeda'), 'on');
  assert.equal(readExtraAnswer({ type: 'toll' }, 'just after the toll'), 'after');
  assert.equal(readExtraAnswer({ type: 'toll' }, 'toll ki mundu'), 'before');
  assert.equal(readExtraAnswer({ type: 'toll' }, "I don't know"), null);
  const j = { type: 'junction', arms: ['Hosur Road from Electronic City', 'Outer Ring Road from BTM Layout'] };
  assert.equal(readExtraAnswer(j, 'from BTM side'), 'Outer Ring Road from BTM Layout');
});

test('already said is skipped; read-back phrase', () => {
  assert.ok(alreadySaid({ type: 'flyover' }, 'accident below the flyover'));
  assert.ok(!alreadySaid({ type: 'flyover' }, 'near the toll towards Silk Board'));
  assert.equal(extrasPhrase({ flyover: 'below', toll: 'after' }), ' It is on the road below the flyover, after crossing the toll booths.');
  assert.equal(extrasForDispatch({ toll: 'before' }), 'before the toll booths');
});
