import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyYesNo,
  evaluateSpeechQuality,
  formatReadback,
  matchClarificationSpeech,
} from '../client/src/voice/voiceHelpers.js';

describe('Voice interaction helpers', () => {
  it('formats spoken read-back confirmation cleanly', () => {
    const readback = formatReadback({
      direction: 'highway',
      landmarks: [
        { type: 'petrol_pump', ordinal: 2, relation: 'after' },
        { type: 'school', ordinal: null, relation: 'near' },
      ],
    });
    assert.equal(readback, 'Samjha: doosra petrol pump, uske baad school. Sahi hai?');
  });

  it('classifies spoken yes/no across Hindi, Telugu, and English', () => {
    assert.equal(classifyYesNo('haan sahi hai'), 'yes');
    assert.equal(classifyYesNo('avunu'), 'yes');
    assert.equal(classifyYesNo('Yes'), 'yes');
    assert.equal(classifyYesNo('nahi galat hai'), 'no');
    assert.equal(classifyYesNo('kaadu'), 'no');
    assert.equal(classifyYesNo('no'), 'no');
    assert.equal(classifyYesNo('school ke paas'), null);
  });

  it('matches spoken clarification answers for direction and nearby landmarks', () => {
    assert.equal(
      matchClarificationSpeech('Hyderabad side jaa rahe hain', { id: 'direction', options: ['Hyderabad side', 'Bengaluru side'] }),
      'Hyderabad side'
    );
    assert.equal(
      matchClarificationSpeech('bangalore vaipu', { id: 'direction', options: ['Hyderabad side', 'Bengaluru side'] }),
      'Bengaluru side'
    );
    assert.equal(
      matchClarificationSpeech('ek mandir hai paas mein', { id: 'nearby_landmark' }),
      'temple'
    );
    assert.equal(
      matchClarificationSpeech('school pakkana undi', { id: 'nearby_landmark' }),
      'school'
    );
  });

  it('flags low confidence (< 0.6) or fewer than 3 words', () => {
    assert.deepEqual(evaluateSpeechQuality('petrol pump', 0.9), {
      ok: false,
      reason: 'short',
    });
    assert.deepEqual(evaluateSpeechQuality('doosre petrol pump ke baad', 0.45), {
      ok: false,
      reason: 'low_confidence',
    });
    assert.deepEqual(evaluateSpeechQuality('doosre petrol pump ke baad school', 0.82), {
      ok: true,
    });
  });
});
