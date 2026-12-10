#!/usr/bin/env node
/**
 * Prints corridor stats for data/road.json + data/landmarks.json.
 * Shows landmark counts by type and by relevance classification.
 *
 *   node scripts/corridor-report.mjs [dataDir] [--write-labels]
 */
import fs from 'node:fs';
import path from 'node:path';
import { labelRoadEnds } from '../client/src/voice/places.js';
import { assignRelevanceClass, RELEVANCE_THRESHOLDS } from '../server/dataLoader.js';
import { projectLandmarksOntoRoad } from '../server/resolver.js';

const dir = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'data';
const roadPath = path.join(dir, 'road.json');
const road = JSON.parse(fs.readFileSync(roadPath, 'utf8'));
const landmarks = JSON.parse(fs.readFileSync(path.join(dir, 'landmarks.json'), 'utf8'));
const labels = labelRoadEnds(road.points);

if (process.argv.includes('--write-labels')) {
  const { name, endA, endB, points, ...rest } = { ...road, ...labels };
  fs.writeFileSync(roadPath, `${JSON.stringify({ name, endA, endB, ...rest, points }, null, 2)}\n`);
  console.log(`[corridor-report] Wrote endA/endB labels to ${roadPath}`);
}

const { roadLength, projected } = projectLandmarksOntoRoad(landmarks, road);

const byClass = {
  roadside: { total: 0, types: {} },
  roadside_extended: { total: 0, types: {} },
  nearby: { total: 0, types: {} },
  contextual: { total: 0, types: {} },
};

for (const p of projected) {
  const cls = assignRelevanceClass(p.distanceToRoad);
  byClass[cls].total++;
  byClass[cls].types[p.type] = (byClass[cls].types[p.type] || 0) + 1;
}

const eligible = byClass.roadside.total + byClass.roadside_extended.total;
const supporting = byClass.nearby.total;
const excluded = byClass.contextual.total;

console.log(`\nRoad: ${road.name} — ${(roadLength / 1000).toFixed(2)} km, ${road.points.length} points`);
console.log(`Ends: endA (points[0]) = ${labels.endA}, endB (last) = ${labels.endB}`);
console.log(`Total raw landmarks: ${projected.length}\n`);
console.log(`Thresholds: roadside ≤${RELEVANCE_THRESHOLDS.ROADSIDE_M}m, roadside_extended ≤${RELEVANCE_THRESHOLDS.ROADSIDE_EXTENDED_M}m, nearby ≤${RELEVANCE_THRESHOLDS.NEARBY_M}m\n`);

for (const [cls, data] of Object.entries(byClass)) {
  const role =
    cls === 'roadside' ? '(primary candidate eligible)' :
    cls === 'roadside_extended' ? '(conditional primary eligible, wider uncertainty)' :
    cls === 'nearby' ? '(supporting/anchor only — never a primary pin)' :
    '(clarification context only — never primary or spatial anchor)';
  if (data.total > 0) {
    console.log(`  ${cls.padEnd(22)} ${String(data.total).padStart(3)}  ${role}`);
    for (const [type, n] of Object.entries(data.types)) {
      console.log(`    ${type.padEnd(16)} ${n}`);
    }
  }
}

console.log(`\nSummary:`);
console.log(`  Primary-eligible:  ${eligible}  (roadside + conditional roadside_extended)`);
console.log(`  Supporting:        ${supporting}  (nearby — usable as anchor clues)`);
console.log(`  Contextual:        ${excluded}  (clarification-only — never primary or spatial anchor)`);
if (road.retrievedAt) {
  console.log(`  Retrieved at:      ${road.retrievedAt} (source: ${road.source || 'OpenStreetMap Overpass'})`);
}
console.log('');
