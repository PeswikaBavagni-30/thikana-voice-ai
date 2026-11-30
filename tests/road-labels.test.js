import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { labelRoadEnds } from '../client/src/voice/places.js';
import { chooseClarification } from '../server/clarify.js';
import {
  assignRelevanceClass,
  isPrimaryEligible,
  LANDMARK_ROLES,
  loadDataset,
  RELEVANCE_THRESHOLDS,
} from '../server/dataLoader.js';
import { parseTranscript } from '../server/parser.js';
import { projectLandmarksOntoRoad, resolveLocation } from '../server/resolver.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const dataset = loadDataset(path.join(ROOT, 'data'), { log: false });

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(js|mjs|json|md|html)$/.test(entry.name) && !/package-lock/.test(entry.name)) out.push(p);
  }
  return out;
}

describe('road end labels come from the loaded road', () => {
  it('road.json stores endA/endB derived from coordinates', () => {
    const derived = labelRoadEnds(dataset.road.points);
    assert.equal(dataset.road.endA, derived.endA);
    assert.equal(dataset.road.endB, derived.endB);
    assert.notEqual(dataset.road.endA, dataset.road.endB);
  });

  it('no "Vijayawada" anywhere in the app when the loaded road does not use it', () => {
    const labels = `${dataset.road.endA} ${dataset.road.endB}`;
    if (/vijayawada/i.test(labels)) return;
    const offenders = walk(ROOT)
      .filter((p) => p !== SELF)
      .filter((p) => /vijayawada|విజయవాడ|विजयवा|விஜயவாடா|ವಿಜಯವಾಡ|വിജയവാഡ|বিজয়ওয়াড়া|વિજયવાડા|ਵਿਜੈਵਾੜਾ/i.test(fs.readFileSync(p, 'utf8')))
      .map((p) => path.relative(ROOT, p));
    assert.deepEqual(offenders, [], `hardcoded Vijayawada found in: ${offenders.join(', ')}`);
  });

  it('clarifying question and answer options use the road labels', () => {
    const parsed = parseTranscript('petrol bunk ke paas');
    const r = resolveLocation({ parsed, dataset });
    const c = chooseClarification({ labels: dataset.road, parsed, candidates: r.candidates, projectedLandmarks: r.projectedLandmarks });
    assert.equal(c.id, 'direction');
    assert.deepEqual([...c.options].sort(), [dataset.road.endA, dataset.road.endB].sort());
    assert.ok(c.question.includes(dataset.road.endA) && c.question.includes(dataset.road.endB));
  });

  it(`classifies all landmarks by relevance thresholds (${RELEVANCE_THRESHOLDS.ROADSIDE_M}/${RELEVANCE_THRESHOLDS.ROADSIDE_EXTENDED_M}/${RELEVANCE_THRESHOLDS.NEARBY_M}m) and keeps contextual clarification-only`, () => {
    const { projected } = projectLandmarksOntoRoad(dataset.landmarks, dataset.road);
    assert.ok(projected.length > 0);
    for (const p of projected) {
      assert.equal(p.relevanceClass, assignRelevanceClass(p.distanceToRoad));
      if (p.relevanceClass === 'contextual') {
        assert.equal(p.role, LANDMARK_ROLES.CLARIFICATION_ONLY);
        assert.equal(isPrimaryEligible(p.relevanceClass), false);
      }
    }
    // Contextual landmarks (e.g. off-corridor temples) must never appear as primary candidates.
    const parsed = parseTranscript('mandir ke paas');
    const res = resolveLocation({ parsed, dataset });
    for (const cand of res.candidates) {
      assert.notEqual(cand.relevanceClass, 'contextual');
      assert.notEqual(cand.relevanceClass, 'nearby');
    }
  });
});
