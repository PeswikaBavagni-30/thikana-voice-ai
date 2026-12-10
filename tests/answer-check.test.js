import test from 'node:test';
import assert from 'node:assert/strict';
import { ruleCheck } from '../server/answerCheck.js';

test('did not hear → re-ask; real answers and "I don\'t know" pass', () => {
  for (const a of ['what?', 'emi?', 'kya?', 'repeat', '', '...']) assert.equal(ruleCheck(a).ok, false, a);
  for (const a of ['towards Silk Board', "I don't know", 'same side', 'yes', 'ade vaipu']) assert.equal(ruleCheck(a).ok, true, a);
});
