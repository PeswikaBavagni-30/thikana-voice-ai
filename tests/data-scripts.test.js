import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildOrderedRoad,
  buildOverpassQuery,
  deduplicateLandmarks,
  parseCliArgs,
  queryOverpass,
  saveFetchedDataset,
  transformOverpassResponse,
} from '../scripts/fetch_osm.js';
import { buildSampleDataset } from '../scripts/make_sample.js';

describe('make_sample dataset generator', () => {
  it('generates 30 clearly labelled SAMPLE landmarks along a gently curved synthetic road', () => {
    const { road, landmarks } = buildSampleDataset();
    assert.match(road.name, /SAMPLE/i);
    assert.ok(road.points.length >= 20);
    assert.equal(landmarks.length, 30);

    for (const lm of landmarks) {
      assert.match(lm.name, /SAMPLE/);
      assert.ok(['petrol_pump', 'school', 'temple'].includes(lm.type));
      assert.equal(typeof lm.lat, 'number');
      assert.equal(typeof lm.lon, 'number');
    }
  });
});

describe('fetch_osm parser and road stitching', () => {
  it('parses comma-separated bbox and highway ref CLI args', () => {
    const parsed = parseCliArgs(['17.20,78.36,17.34,78.46', 'NH44']);
    assert.deepEqual(parsed, {
      south: 17.2,
      west: 78.36,
      north: 17.34,
      east: 78.46,
      ref: 'NH44',
    });
  });

  it('rejects invalid bounding boxes cleanly', () => {
    assert.throws(() => parseCliArgs(['18.0,78.0,17.0,79.0', 'NH44']), /south.*north/i);
    assert.throws(() => parseCliArgs(['bad', 'NH44']), /Invalid or missing bounding box/i);
  });

  it('orders reversed/out-of-order highway way segments end-to-end', () => {
    const nodeCoords = new Map([
      [1, { lat: 17.2, lon: 78.36 }],
      [2, { lat: 17.21, lon: 78.37 }],
      [3, { lat: 17.22, lon: 78.38 }],
      [4, { lat: 17.23, lon: 78.39 }],
    ]);
    const ways = [
      { id: 102, nodes: [4, 3], tags: { highway: 'trunk', ref: 'NH44', name: 'NH 44' } },
      { id: 101, nodes: [1, 2, 3], tags: { highway: 'trunk', ref: 'NH44', name: 'NH 44' } },
    ];

    const road = buildOrderedRoad(ways, nodeCoords, 'NH44');
    assert.equal(road.name, 'NH 44');
    assert.deepEqual(road.points, [
      [17.2, 78.36],
      [17.21, 78.37],
      [17.22, 78.38],
      [17.23, 78.39],
    ]);
  });

  it('handles missing landmark names and way centers', () => {
    const mockOverpass = {
      elements: [
        {
          type: 'node',
          id: 10,
          lat: 17.25,
          lon: 78.39,
          tags: { amenity: 'fuel' },
        },
        {
          type: 'way',
          id: 20,
          center: { lat: 17.26, lon: 78.4 },
          tags: { amenity: 'school', name: 'ZP High School' },
        },
        {
          type: 'node',
          id: 30,
          lat: 17.27,
          lon: 78.41,
          tags: { amenity: 'place_of_worship', religion: 'hindu' },
        },
      ],
    };

    const { landmarks } = transformOverpassResponse(mockOverpass, 'NH44');
    assert.equal(landmarks.length, 3);
    assert.equal(landmarks[0].type, 'petrol_pump');
    assert.equal(landmarks[0].name, 'Unnamed Petrol Pump');
    assert.equal(landmarks[0].nameIsFallback, true);
    assert.equal(landmarks[0].dataSource, 'osm');
    assert.equal(landmarks[1].type, 'school');
    assert.equal(landmarks[1].name, 'ZP High School');
    assert.equal(landmarks[2].type, 'temple');
    assert.equal(landmarks[2].name, 'Unnamed Hindu Temple');
  });

  it('builds name+ref Overpass query for named flyovers and handles relation landmarks + highway ways without ref', () => {
    const query = buildOverpassQuery({
      south: 17.17,
      west: 78.29,
      north: 17.35,
      east: 78.47,
      ref: 'Dr.Manmohan Singh Flyover',
    });
    assert.match(query, /"name"~"Dr\\\.\?\\s\*Manmohan\\s\+Singh\\s\+Flyover"/);
    assert.match(query, /"amenity"="hospital"/);
    assert.match(query, /"highway"="bus_stop"/);

    const mockOverpass = {
      elements: [
        { type: 'node', id: 1, lat: 17.20, lon: 78.35 },
        { type: 'node', id: 2, lat: 17.22, lon: 78.37 },
        {
          type: 'way',
          id: 500,
          nodes: [1, 2],
          tags: { highway: 'trunk', name: 'Dr.Manmohan Singh Flyover' }, // no ref tag!
        },
        {
          type: 'relation',
          id: 900,
          center: { lat: 17.21, lon: 78.36 },
          tags: { amenity: 'hospital', name: 'Corridor Hospital' },
        },
        {
          type: 'node',
          id: 901,
          lat: 0,
          lon: 0, // invalid null-island coordinate — must be ignored
          tags: { amenity: 'fuel', name: 'Bad Coord Pump' },
        },
        {
          type: 'node',
          id: 902,
          lat: Number.NaN,
          lon: 78.36, // invalid NaN coordinate — must be ignored
          tags: { amenity: 'fuel', name: 'NaN Coord Pump' },
        },
      ],
    };

    const { landmarks, road } = transformOverpassResponse(
      mockOverpass,
      'Dr.Manmohan Singh Flyover',
      { retrievedAt: '2026-11-29T00:00:00.000Z' }
    );
    assert.equal(road.name, 'Dr.Manmohan Singh Flyover');
    assert.equal(road.points.length, 2);
    assert.equal(road.retrievedAt, '2026-11-29T00:00:00.000Z');
    assert.equal(landmarks.length, 1);
    assert.equal(landmarks[0].id, 'relation/900');
    assert.equal(landmarks[0].type, 'hospital');
  });

  it('deduplicates overlapping node/way POIs while preferring explicit names', () => {
    const deduped = deduplicateLandmarks([
      { id: 'node/1', type: 'temple', name: 'Unnamed Hindu Temple', nameIsFallback: true, lat: 17.319542, lon: 78.402072 },
      { id: 'way/2', type: 'temple', name: 'Pochamma Temple', lat: 17.319536, lon: 78.402066 },
    ]);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0].name, 'Pochamma Temple');
  });

  it('handles Overpass 429 rate-limit, timeout, and network errors cleanly', async () => {
    await assert.rejects(
      () =>
        queryOverpass('[out:json];node(1,1,2,2);out;', {
          urls: ['https://example.invalid/overpass'],
          fetchFn: async () => ({ status: 429, headers: new Map([['retry-after', '30']]) }),
        }),
      /429/
    );

    await assert.rejects(
      () =>
        queryOverpass('[out:json];node(1,1,2,2);out;', {
          urls: ['https://example.invalid/overpass'],
          fetchFn: async () => {
            const err = new Error('aborted');
            err.name = 'TimeoutError';
            throw err;
          },
        }),
      /timed out/i
    );
  });

  it('preserves existing valid road.json and landmarks.json when fetch returns empty', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-fetch-guard-'));
    try {
      const existingRoad = { name: 'Dr.Manmohan Singh Flyover', points: [[17.18, 78.30], [17.32, 78.43]] };
      const existingLandmarks = [{ id: 'node/1', type: 'petrol_pump', name: 'Existing Pump', lat: 17.25, lon: 78.38 }];
      fs.writeFileSync(path.join(tmpDir, 'road.json'), JSON.stringify(existingRoad));
      fs.writeFileSync(path.join(tmpDir, 'landmarks.json'), JSON.stringify(existingLandmarks));

      const res = saveFetchedDataset({
        dataDir: tmpDir,
        landmarks: [],
        road: { name: 'Empty', points: [] },
      });
      assert.equal(res.wroteRoad, false);
      assert.equal(res.wroteLandmarks, false);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmpDir, 'road.json'), 'utf8')).points.length, 2);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmpDir, 'landmarks.json'), 'utf8')).length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
