import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chooseClarification } from '../server/clarify.js';
import { loadDataset } from '../server/dataLoader.js';
import { createApp } from '../server/index.js';
import { parseTranscript } from '../server/parser.js';
import { resolveLocation } from '../server/resolver.js';

const REPO_DATA_DIR = path.resolve(process.cwd(), 'data');

describe('Offline parser (cross-script, ordinals, relations, soft clues, urgency)', () => {
  it('parses Telugu, Hindi, and English synonyms & ordinals', () => {
    const te = parseTranscript('రెండవ పెట్రోల్ బంక్ తర్వాత పాఠశాల దగ్గర, గుడి ఎదురుగా');
    assert.equal(te.landmarks.length, 3);
    assert.deepEqual(
      te.landmarks.map((l) => ({ type: l.type, ordinal: l.ordinal, relation: l.relation })),
      [
        { type: 'petrol_pump', ordinal: 2, relation: 'after' },
        { type: 'school', ordinal: null, relation: 'near' },
        { type: 'temple', ordinal: null, relation: 'opposite' },
      ]
    );

    const hi = parseTranscript('Hyderabad side दूसरे पेट्रोल पंप के पास मंदिर के सामने, bade peepal ke peeche');
    assert.equal(hi.direction, 'Hyderabad side');
    assert.equal(hi.landmarks[0].type, 'petrol_pump');
    assert.equal(hi.landmarks[0].ordinal, 2);
    assert.equal(hi.landmarks[0].relation, 'near');
    assert.equal(hi.landmarks[1].type, 'temple');
    assert.equal(hi.landmarks[1].relation, 'opposite');
    assert.ok(hi.soft.includes('bade peepal'));
    assert.equal(hi.urgent, false);
  });

  it('captures soft clues without treating them as primary landmarks', () => {
    const parsed = parseTranscript('Bengaluru side 1st temple near blue house and banyan tree');
    assert.equal(parsed.direction, 'Bengaluru side');
    assert.equal(parsed.landmarks.length, 1);
    assert.equal(parsed.landmarks[0].type, 'temple');
    assert.equal(parsed.landmarks[0].ordinal, 1);
    assert.ok(parsed.soft.includes('blue house'));
    assert.ok(parsed.soft.includes('banyan'));
  });

  it('scores opposite-side relation within 150m and uses soft clues only for tie-breaking', () => {
    const syntheticDataset = {
      source: 'sample',
      road: {
        name: 'Test Road',
        points: [
          [17.2000, 78.4000],
          [17.2100, 78.4000],
        ],
      },
      landmarks: [
        { id: 'p1', type: 'petrol_pump', name: 'Highway Pump', lat: 17.2020, lon: 78.3995 },
        { id: 't1', type: 'temple', name: 'Peepal Hanuman Temple', lat: 17.2021, lon: 78.4004 },
        { id: 't2', type: 'temple', name: 'Same Side Temple', lat: 17.2022, lon: 78.3994 },
      ],
    };

    const parsed = parseTranscript('Hyderabad side petrol pump ke saamne mandir, peepal tree');
    const { candidates } = resolveLocation({ parsed, dataset: syntheticDataset });
    assert.equal(candidates[0].id, 't1');
    assert.ok(candidates[0].matchedClues.some((c) => c.includes('opposite Highway Pump')));
  });
});

describe('Required 4 emergency dispatch phrases against loaded dataset', () => {
  const dataset = loadDataset(REPO_DATA_DIR);

  it('1. "Hyderabad side doosre petrol pump ke paas" (clear match)', () => {
    const parsed = parseTranscript('Hyderabad side doosre petrol pump ke paas');
    assert.equal(parsed.direction, 'Hyderabad side');
    assert.equal(parsed.landmarks[0].type, 'petrol_pump');
    assert.equal(parsed.landmarks[0].ordinal, 2);

    const { candidates } = resolveLocation({ parsed, dataset });
    assert.ok(candidates.length >= 1 && candidates.length <= 3);
    assert.equal(candidates[0].type, 'petrol_pump');
    assert.equal(candidates[0].direction, 'forward');
    assert.ok(candidates[0].confidence >= 0.4 && candidates[0].confidence <= 0.95);
    assert.equal(
      candidates[0].radiusMeters,
      Math.round(150 + (1 - candidates[0].confidence) * 1500)
    );
    assert.ok(candidates[0].matchedClues.length > 0);
  });

  it('2. "petrol bunk ke paas badi" (ambiguous: triggers a clarification question)', () => {
    const parsed = parseTranscript('petrol bunk ke paas badi');
    assert.equal(parsed.urgent, false);
    assert.equal(parsed.landmarks.length, 2);
    assert.equal(parsed.landmarks[0].type, 'petrol_pump');
    assert.equal(parsed.landmarks[0].relation, 'near');
    assert.equal(parsed.landmarks[1].type, 'school');

    const { candidates, projectedLandmarks } = resolveLocation({ parsed, dataset });
    assert.ok(candidates.length >= 2);
    assert.ok(candidates[0].confidence - candidates[1].confidence < 0.15);

    const clarification = chooseClarification({ parsed, candidates, projectedLandmarks });
    assert.equal(clarification.needed, true);
    assert.equal(clarification.id, 'direction');
    assert.match(clarification.question, /direction/i);
  });

  it('3. "Bengaluru side dusra petrol bank" (mishearing: bank -> pump)', () => {
    const parsed = parseTranscript('Bengaluru side dusra petrol bank');
    assert.equal(parsed.direction, 'Bengaluru side');
    assert.equal(parsed.landmarks[0].type, 'petrol_pump');
    assert.equal(parsed.landmarks[0].ordinal, 2);

    const { candidates } = resolveLocation({ parsed, dataset });
    assert.equal(candidates[0].type, 'petrol_pump');
    assert.equal(candidates[0].direction, 'reverse');
    assert.ok(candidates[0].confidence >= 0.4);
  });

  it('5. "Bengaluru vaipu moodo petrol bunk daggara" (Telugu-English)', () => {
    const parsed = parseTranscript('Bengaluru vaipu moodo petrol bunk daggara');
    assert.equal(parsed.direction, 'Bengaluru side');
    assert.equal(parsed.landmarks[0].ordinal, 3);
    const { candidates } = resolveLocation({ parsed, dataset });
    assert.equal(candidates[0].type, 'petrol_pump');
    assert.ok(candidates[0].confidence >= 0.4);
  });

  it('4. "saans nahi aa rahi, doosre petrol pump ke paas" (urgent)', () => {
    const parsed = parseTranscript('saans nahi aa rahi, doosre petrol pump ke paas');
    assert.equal(parsed.urgent, true);
    assert.equal(parsed.landmarks.length, 1);
    assert.equal(parsed.landmarks[0].type, 'petrol_pump');
    assert.equal(parsed.landmarks[0].ordinal, 2);
    assert.equal(parsed.landmarks[0].relation, 'near');

    const { candidates } = resolveLocation({ parsed, dataset });
    assert.ok(candidates.length >= 1 && candidates.length <= 3);
    assert.equal(candidates[0].type, 'petrol_pump');
    assert.ok(candidates[0].matchedClues.some((c) => c.includes('#2 petrol_pump')));
  });
});

describe('POST /api/parse, /api/resolve, /api/clarify HTTP endpoints', () => {
  let server;
  let baseUrl;
  let tempRoot;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-nlp-'));
    const tempDistDir = path.join(tempRoot, 'dist');
    fs.mkdirSync(tempDistDir, { recursive: true });
    fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<html><body>Thikana</body></html>');

    const app = createApp({ clientDistDir: tempDistDir, dataDir: REPO_DATA_DIR });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('supports end-to-end parse -> resolve -> clarify flow', async () => {
    const parseRes = await fetch(`${baseUrl}/api/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'saans nahi aa rahi, doosre petrol pump ke paas',
        lang: 'hi-IN',
      }),
    });
    assert.equal(parseRes.status, 200);
    const parsed = await parseRes.json();
    assert.equal(parsed.urgent, true);

    const resolveRes = await fetch(`${baseUrl}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parsed }),
    });
    assert.equal(resolveRes.status, 200);
    const resolved = await resolveRes.json();
    assert.ok(resolved.candidates.length >= 2);
    assert.equal(resolved.clarification.needed, true);
    assert.equal(resolved.clarification.id, 'direction');

    // Answer the direction clarification and confirm re-scoring narrows to forward direction
    const clarifyRes = await fetch(`${baseUrl}/api/clarify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parsed,
        questionId: 'direction',
        answer: 'Hyderabad side',
      }),
    });
    assert.equal(clarifyRes.status, 200);
    const clarified = await clarifyRes.json();
    assert.deepEqual(clarified.directionsEvaluated, ['forward']);
    assert.equal(clarified.candidates[0].direction, 'forward');
    assert.ok(clarified.candidates[0].confidence > resolved.candidates[0].confidence);
  });
});
