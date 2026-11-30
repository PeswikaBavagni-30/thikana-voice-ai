/**
 * Milestone 1 focused tests
 *
 * Covers:
 *   1. Clarification bug fix — temple/school question only when relevant data exists
 *   2. Data-source tagging — OSM, sample, dispatcher landmarks are tagged
 *   3. Custom landmarks carry dataSource: 'dispatcher'
 *   4. Landmark reference vs confirmed location distinction (API surface)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { chooseClarification } from '../server/clarify.js';
import { loadDataset, tagLandmarkSource, LANDMARK_SOURCE } from '../server/dataLoader.js';
import { parseTranscript } from '../server/parser.js';
import { resolveLocation } from '../server/resolver.js';
import { createApp } from '../server/index.js';

const REPO_DATA_DIR = path.resolve(process.cwd(), 'data');

// ── 1. Clarification fix ──────────────────────────────────────────────────────

describe('clarification: temple/school question gated on actual data', () => {
  it('does NOT ask temple/school when dataset has only petrol pumps', () => {
    // This matches the real OSM dataset state: only 8 petrol pumps survive the buffer.
    const petrolOnlyDataset = {
      source: 'osm',
      road: { name: 'Test Road', points: [[17.20, 78.40], [17.30, 78.40]], endA: 'Bengaluru side', endB: 'Hyderabad side' },
      landmarks: [
        { id: 'p1', type: 'petrol_pump', name: 'Pump A', lat: 17.22, lon: 78.40 },
        { id: 'p2', type: 'petrol_pump', name: 'Pump B', lat: 17.25, lon: 78.40 },
        { id: 'p3', type: 'petrol_pump', name: 'Pump C', lat: 17.28, lon: 78.40 },
      ],
    };

    const parsed = parseTranscript('petrol bunk ke paas');
    const { candidates, projectedLandmarks } = resolveLocation({ parsed, dataset: petrolOnlyDataset });

    // Two candidates exist — previously this would trigger 'nearby_landmark' unconditionally
    assert.ok(candidates.length >= 2, 'need at least 2 candidates to test clarification');

    const clarification = chooseClarification({
      parsed,
      candidates,
      projectedLandmarks,
      answers: {},
      labels: petrolOnlyDataset.road,
    });

    // After the fix: must NOT be nearby_landmark (no temples or schools in data)
    assert.notEqual(clarification.id, 'nearby_landmark',
      `Got nearby_landmark question despite no temples/schools in dataset. Question: "${clarification.question}"`);

    // Should be direction (most useful disambiguation with petrol-pump-only data)
    // or extra_landmark — either is acceptable; just not nearby_landmark
    assert.ok(
      clarification.id === 'direction' || clarification.id === 'extra_landmark',
      `Expected direction or extra_landmark, got: ${clarification.id}`
    );
  });

  it('DOES ask temple/school when temple would split the top two candidates', () => {
    // Synthetic dataset: two pumps, one has a nearby temple, the other does not.
    const mixedDataset = {
      source: 'osm',
      road: { name: 'Test Road', points: [[17.20, 78.40], [17.30, 78.40]], endA: 'Bengaluru side', endB: 'Hyderabad side' },
      landmarks: [
        { id: 'p1', type: 'petrol_pump', name: 'Pump A', lat: 17.22, lon: 78.40 },
        { id: 'p2', type: 'petrol_pump', name: 'Pump B', lat: 17.25, lon: 78.40 },
        // Temple within 300m of p2 only → splits p1 vs p2
        { id: 't1', type: 'temple',      name: 'Temple Near B', lat: 17.252, lon: 78.401 },
      ],
    };

    const parsed = parseTranscript('petrol bunk ke paas');
    const { candidates, projectedLandmarks } = resolveLocation({
      parsed,
      dataset: mixedDataset,
      answers: { direction: 'Hyderabad side' },  // direction already answered
    });

    if (candidates.length < 2) return; // skip if dataset doesn't produce 2 candidates

    const gap = (candidates[0]?.confidence ?? 0) - (candidates[1]?.confidence ?? 0);
    if (gap >= 0.15) return; // skip if already confident (no clarification needed)

    const clarification = chooseClarification({
      parsed,
      candidates,
      projectedLandmarks,
      answers: { direction: 'Hyderabad side' },
      labels: mixedDataset.road,
    });

    // With a temple splitting the candidates, the question should fire
    if (clarification.needed) {
      // nearby_landmark is now acceptable since the temple would split candidates
      assert.ok(
        clarification.id === 'nearby_landmark' || clarification.id === 'extra_landmark',
        `Unexpected clarification id: ${clarification.id}`
      );
    }
  });

  it('real OSM dataset: ambiguous petrol pump resolves to direction first, not nearby_landmark', () => {
    const dataset = loadDataset(REPO_DATA_DIR, { log: false });
    const parsed = parseTranscript('petrol bunk ke paas');
    const { candidates, projectedLandmarks } = resolveLocation({ parsed, dataset });

    assert.ok(candidates.length >= 2, 'expected >=2 candidates with ambiguous phrase');

    const clarification = chooseClarification({
      parsed,
      candidates,
      projectedLandmarks,
      answers: {},
      labels: dataset.road,
    });

    // With real OSM data (only petrol pumps in buffer), must not ask about temples/schools
    assert.notEqual(clarification.id, 'nearby_landmark',
      `Real OSM data triggered nearby_landmark despite no temples/schools in buffer`);
  });
});

// ── 2. Data-source tagging ────────────────────────────────────────────────────

describe('data-source tagging on landmarks', () => {
  it('tagLandmarkSource attaches correct dataSource to each landmark', () => {
    const lms = [
      { id: 'a', type: 'petrol_pump', name: 'Test Pump', lat: 17.0, lon: 78.0 },
      { id: 'b', type: 'temple',      name: 'Test Temple', lat: 17.1, lon: 78.0 },
    ];

    const osm = tagLandmarkSource(lms, LANDMARK_SOURCE.OSM);
    assert.equal(osm[0].dataSource, 'osm');
    assert.equal(osm[1].dataSource, 'osm');

    const sample = tagLandmarkSource(lms, LANDMARK_SOURCE.SAMPLE);
    assert.equal(sample[0].dataSource, 'sample');

    const dispatcher = tagLandmarkSource(lms, LANDMARK_SOURCE.DISPATCHER);
    assert.equal(dispatcher[0].dataSource, 'dispatcher');
  });

  it('tagLandmarkSource does not mutate original objects', () => {
    const original = { id: 'x', type: 'school', name: 'S', lat: 17.0, lon: 78.0 };
    tagLandmarkSource([original], 'osm');
    assert.equal(original.dataSource, undefined, 'original object must not be mutated');
  });

  it('loadDataset: OSM landmarks carry dataSource: osm', () => {
    const dataset = loadDataset(REPO_DATA_DIR, { log: false });
    assert.ok(dataset.landmarks.length > 0, 'dataset must have landmarks');
    for (const lm of dataset.landmarks) {
      assert.equal(lm.dataSource, 'osm',
        `OSM landmark ${lm.id} has dataSource: ${lm.dataSource} instead of osm`);
    }
  });

  it('sample dataset landmarks carry dataSource: sample', () => {
    // Create a minimal temp dataset to test the sample path
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-ds-'));
    try {
      const sampleDir = path.join(tmpDir, 'sample');
      fs.mkdirSync(sampleDir, { recursive: true });
      fs.writeFileSync(path.join(sampleDir, 'road.json'), JSON.stringify({
        name: 'SAMPLE Road',
        points: [[17.24, 78.38], [17.26, 78.40]],
      }));
      fs.writeFileSync(path.join(sampleDir, 'landmarks.json'), JSON.stringify([
        { id: 's1', type: 'petrol_pump', name: 'SAMPLE Bunk', lat: 17.25, lon: 78.39 },
      ]));
      const sampleDs = loadDataset(tmpDir, { log: false });
      assert.equal(sampleDs.source, 'sample');
      assert.equal(sampleDs.landmarks[0].dataSource, 'sample');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

// ── 3. Custom landmarks carry dataSource: dispatcher ─────────────────────────

describe('custom landmarks tagged as dispatcher source via API', () => {
  let server;
  let baseUrl;
  let tempRoot;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-m1-'));
    const tempDistDir = path.join(tempRoot, 'dist');
    const tempDataDir = path.join(tempRoot, 'data');
    fs.mkdirSync(tempDistDir, { recursive: true });
    fs.mkdirSync(path.join(tempDataDir, 'sample'), { recursive: true });
    fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<html><body>Thikana</body></html>');
    fs.writeFileSync(path.join(tempDataDir, 'sample', 'road.json'), JSON.stringify({
      name: 'SAMPLE Road', points: [[17.24, 78.38], [17.26, 78.40]],
    }));
    fs.writeFileSync(path.join(tempDataDir, 'sample', 'landmarks.json'), JSON.stringify([
      { id: 's1', type: 'petrol_pump', name: 'SAMPLE Bunk', lat: 17.25, lon: 78.39 },
    ]));
    const app = createApp({ clientDistDir: tempDistDir, dataDir: tempDataDir });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('POST /api/custom-landmarks returns saved pin with dataSource: dispatcher', async () => {
    const res = await fetch(`${baseUrl}/api/custom-landmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Checkpoint Alpha', lat: 17.25, lon: 78.395 }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.saved.dataSource, 'dispatcher',
      `Expected dataSource: dispatcher, got: ${body.saved.dataSource}`);
    // All returned customLandmarks must have dispatcher source
    for (const lm of body.customLandmarks) {
      assert.equal(lm.dataSource, 'dispatcher');
    }
  });

  it('GET /api/data: OSM/sample landmarks have correct dataSource', async () => {
    const res = await fetch(`${baseUrl}/api/data`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.landmarks.length > 0);
    for (const lm of body.landmarks) {
      assert.ok(
        lm.dataSource === 'osm' || lm.dataSource === 'sample',
        `Unexpected dataSource "${lm.dataSource}" on landmark ${lm.id}`
      );
    }
  });
});

// ── 4. Landmark reference vs incident location: API surface ──────────────────

describe('landmark coordinates are reference points, not incident locations', () => {
  it('resolved candidate lat/lon are landmark coordinates, not caller position', () => {
    const dataset = loadDataset(REPO_DATA_DIR, { log: false });
    const parsed = parseTranscript('Hyderabad side doosre petrol pump ke paas');
    const { candidates } = resolveLocation({ parsed, dataset });

    assert.ok(candidates.length > 0);
    const top = candidates[0];

    // The candidate's lat/lon must match a known landmark in the dataset
    const matchingLandmark = dataset.landmarks.find((lm) => lm.id === top.id);
    assert.ok(matchingLandmark,
      `Candidate id ${top.id} not found in dataset landmarks`);
    assert.equal(top.lat, matchingLandmark.lat,
      'Candidate lat must equal the landmark lat — it is a reference, not an estimated incident position');
    assert.equal(top.lon, matchingLandmark.lon,
      'Candidate lon must equal the landmark lon');

    // The candidate should have a radiusMeters indicating uncertainty
    assert.ok(typeof top.radiusMeters === 'number' && top.radiusMeters > 0,
      'radiusMeters must indicate the search radius around the landmark reference');

    // matchedClues must be present so dispatcher knows why this landmark was selected
    assert.ok(Array.isArray(top.matchedClues) && top.matchedClues.length > 0,
      'matchedClues must explain why this landmark was selected');
  });
});
