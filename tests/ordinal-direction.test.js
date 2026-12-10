import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { chooseClarification } from '../server/clarify.js';
import { loadDataset } from '../server/dataLoader.js';
import { parseTranscript } from '../server/parser.js';
import { resolveLocation } from '../server/resolver.js';

const REPO_DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

function clarifyFor(text, answers = {}) {
  const dataset = loadDataset(REPO_DATA_DIR, { log: false });
  const parsed = parseTranscript(text);
  const { candidates, projectedLandmarks } = resolveLocation({ parsed, dataset, answers });
  return {
    candidates,
    clarification: chooseClarification({
      parsed,
      candidates,
      projectedLandmarks,
      answers,
      labels: dataset.road,
    }),
  };
}

describe('Ordinal without travel direction', () => {
  it('asks for direction instead of trusting a score gap between opposite-end interpretations', () => {
    const { candidates, clarification } = clarifyFor('Second petrol pump near a school');
    assert.ok(candidates.length >= 2);
    assert.notEqual(candidates[0].direction, candidates[1].direction);
    assert.equal(clarification.needed, true);
    assert.equal(clarification.id, 'direction');
  });

  it('does not ask for direction once the caller states it', () => {
    const { clarification } = clarifyFor('Hyderabad side second petrol pump');
    assert.notEqual(clarification.id, 'direction');
  });

  it('does not re-ask direction after it was already asked', () => {
    const { clarification } = clarifyFor('Second petrol pump near a school', { askedIds: ['direction'] });
    assert.notEqual(clarification.id, 'direction');
  });
});

describe('.env.example placeholders', () => {
  it('treats placeholder key values as unset', async () => {
    const { scrubPlaceholderKeys } = await import('../server/index.js');
    const env = scrubPlaceholderKeys({ LLM_API_KEY: 'your_key_here', SARVAM_API_KEY: ' ', WHISPER_API_KEY: 'sk-real' });
    assert.equal(env.LLM_API_KEY, undefined);
    assert.equal(env.SARVAM_API_KEY, undefined);
    assert.equal(env.WHISPER_API_KEY, 'sk-real');
  });
});

// Regressions found by testing realistic, unscripted caller descriptions.
describe('Real-world caller regressions', () => {
  const dataset = loadDataset(REPO_DATA_DIR, { log: false });
  const run = (text, answers = {}, history = []) => {
    const parsed = parseTranscript(text);
    const res = resolveLocation({ parsed, dataset, answers });
    const clar = chooseClarification({
      parsed, candidates: res.candidates, projectedLandmarks: res.projectedLandmarks,
      contextualLandmarks: res.contextualLandmarks, answers, clarificationHistory: history,
      labels: dataset.road, insufficientEvidence: res.insufficientEvidence,
    });
    return { parsed, res, clar };
  };

  it('counts ordinals only over road-visible landmarks ("Bengaluru side first petrol pump")', () => {
    const { res } = run('Bengaluru side pehla petrol pump');
    assert.equal(res.insufficientEvidence, false);
    assert.equal(res.candidates[0].type, 'petrol_pump');
    assert.equal(res.candidates[0].relevanceClass, 'roadside');
  });

  it('takes the last direction when the caller corrects themselves', () => {
    assert.equal(run('Bengaluru side... no no sorry Hyderabad side, first petrol pump').parsed.direction, 'Hyderabad side');
  });

  it('flags urgency for everyday English and native-script accident words', () => {
    for (const t of ['my father collapsed near the hospital',
      'हैदराबाद की तरफ पेट्रोल पंप के पास एक्सीडेंट',
      'పెట్రోల్ బంక్ దగ్గర ప్రమాదం']) {
      assert.equal(parseTranscript(t).urgent, true, t);
    }
  });

  it('uses a roadside landmark given in answer after an off-road-only first description', () => {
    const first = run('gudi daggara unnam');
    assert.equal(first.res.insufficientEvidence, true);
    const after = run('gudi daggara unnam', { extraText: 'Hyderabad side rendo petrol bunk daggara' });
    assert.equal(after.res.insufficientEvidence, false);
    assert.equal(after.res.candidates[0].type, 'petrol_pump');
    assert.ok(after.res.unresolvedReferences.some((c) => c.type === 'temple'));
  });

  it('keeps a first description of only relative references insufficient (no pump pin from "after the pump")', () => {
    assert.equal(run('Near the temple, after the petrol pump').res.insufficientEvidence, true);
  });

  it('stops asking for "another landmark" after two failed asks and hands off to the dispatcher', () => {
    const history = [{ questionId: 'extra_landmark' }, { questionId: 'extra_landmark' }];
    const { clar } = run('mandir ke paas', { askedIds: ['extra_landmark'] }, history);
    assert.equal(clar.needed, false);
    assert.equal(clar.exhausted, true);
  });

  it('treats a caller-named landmark from a clarification answer as evidence', () => {
    const { res } = run('just after the hospital going towards Hyderabad', { extraText: 'LIMS HOSPITAL' });
    assert.equal(res.candidates[0].name, 'LIMS HOSPITAL');
    assert.ok(res.candidates[0].evidenceBreakdown.some((e) => e.factor === 'caller_named'));
  });

  it('merges repeated words ("bus stop bus stop") into one reference after answers', () => {
    const { res } = run('near the the bus stop bus stop', { extraText: 'Hyderabad side' });
    assert.ok(res.candidates.length > 0);
  });
});
