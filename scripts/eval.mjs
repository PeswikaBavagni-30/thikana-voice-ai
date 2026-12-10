#!/usr/bin/env node
/**
 * Offline evaluation of the Thikana parser + resolver on hand-labelled,
 * code-mixed caller phrases (tests/eval/cases.json). No API keys needed.
 *
 *   npm run eval            -> summary table
 *   npm run eval -- --fail  -> also list every failing case
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTranscript } from '../server/parser.js';
import { resolveLocation } from '../server/resolver.js';
import { loadDataset } from '../server/dataLoader.js';
import { chooseClarification } from '../server/clarify.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cases = JSON.parse(fs.readFileSync(path.join(root, 'tests/eval/cases.json'), 'utf8'));
const dataset = loadDataset(path.join(root, 'data'));
dataset.customLandmarks = [];
const showFails = process.argv.includes('--fail');

const tally = { types: [0, 0], ordinal: [0, 0], direction: [0, 0], urgent: [0, 0], fullParse: [0, 0], pinType: [0, 0], confident: [0, 0], insufficient: [0, 0] };
const hit = (k, ok) => {
  tally[k][1] += 1;
  if (ok) tally[k][0] += 1;
  return ok;
};
const fails = [];

for (const c of cases) {
  const p = parseTranscript(c.text, c.lang, []);
  const gotTypes = (p.landmarks || []).map((l) => l.type);
  const e = c.expect;
  const problems = [];

  const typesOk = JSON.stringify(gotTypes) === JSON.stringify(e.types);
  if (!hit('types', typesOk)) problems.push(`types ${JSON.stringify(gotTypes)} != ${JSON.stringify(e.types)}`);
  let ok = typesOk;

  if (e.ordinal !== undefined) {
    const got = p.landmarks?.[0]?.ordinal ?? null;
    if (!hit('ordinal', got === e.ordinal)) { problems.push(`ordinal ${got} != ${e.ordinal}`); ok = false; }
  }
  if (e.direction !== undefined) {
    if (!hit('direction', p.direction === e.direction)) { problems.push(`direction ${p.direction} != ${e.direction}`); ok = false; }
  }
  if (!hit('urgent', Boolean(p.urgent) === e.urgent)) { problems.push(`urgent ${p.urgent} != ${e.urgent}`); ok = false; }
  hit('fullParse', ok);

  if (gotTypes.length) {
    const r = resolveLocation({ parsed: p, dataset, answers: {}, phoneLocation: null });
    const top = r.candidates?.[0];
    hit('insufficient', Boolean(r.insufficientEvidence));
    const clar = chooseClarification({
      parsed: p,
      candidates: r.candidates || [],
      projectedLandmarks: r.projectedLandmarks || [],
      contextualLandmarks: r.contextualLandmarks || [],
      answers: {},
      labels: dataset.road,
      insufficientEvidence: Boolean(r.insufficientEvidence),
      pumpBrands: r.pumpBrands,
    });
    // "Settled" = an eligible pin exists AND the clarifier has no question left to ask.
    hit('confident', Boolean(top && !r.insufficientEvidence && !clar.needed));
    if (top) hit('pinType', e.types.includes(top.type));
  }
  if (problems.length) fails.push({ text: c.text, problems });
}

const pct = ([a, b]) => (b ? `${((100 * a) / b).toFixed(0)}%`.padStart(5) + `  (${a}/${b})` : 'n/a');
console.log(`\nThikana offline eval — ${cases.length} code-mixed caller phrases (data=${dataset.source})\n`);
console.log(`  Landmark types extracted correctly   ${pct(tally.types)}`);
console.log(`  Ordinal (1st/2nd/3rd) correct        ${pct(tally.ordinal)}`);
console.log(`  Travel direction correct             ${pct(tally.direction)}`);
console.log(`  Urgency detected correctly           ${pct(tally.urgent)}`);
console.log(`  Fully correct parse                  ${pct(tally.fullParse)}`);
console.log(`  Top pin is a plausible landmark type ${pct(tally.pinType)}`);
console.log(`  Insufficient evidence (no pin)       ${pct(tally.insufficient)}  <- e.g. category only mapped >800m off-road`);
console.log(`  Pin settled with no clarifying q.    ${pct(tally.confident)}  <- rest trigger a clarifying question`);
console.log('\n  Note: hand-written synthetic phrases, not a real-world accuracy measurement.');

if (showFails && fails.length) {
  console.log('\nFailures:');
  for (const f of fails) console.log(`  - "${f.text}": ${f.problems.join('; ')}`);
}
console.log('');
