// Temporary diagnostic: print all 38 raw landmarks sorted by distance from road.
// Delete after Milestone 2 is done.
import { projectLandmarksOntoRoad } from '../server/resolver.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = JSON.parse(fs.readFileSync(path.join(root, 'data/landmarks.json'), 'utf8'));
const road = JSON.parse(fs.readFileSync(path.join(root, 'data/road.json'), 'utf8'));

const { projected } = projectLandmarksOntoRoad(raw, road);
const sorted = [...projected].sort((a, b) => a.distanceToRoad - b.distanceToRoad);

console.log('\nAll 38 landmarks sorted by distance from road:\n');
console.log('Dist(m)  Type          Name');
console.log('-------  ------------  ------------------------------------------------');
for (const p of sorted) {
  const cls =
    p.distanceToRoad <= 150 ? 'ROADSIDE' :
    p.distanceToRoad <= 400 ? 'RD_EXT  ' :
    p.distanceToRoad <= 800 ? 'NEARBY  ' : 'CONTEXT ';
  console.log(`${String(p.distanceToRoad).padStart(5)}m  [${cls}]  ${p.type.padEnd(12)}  ${p.name}`);
}

const counts = { roadside: 0, roadside_extended: 0, nearby: 0, contextual: 0 };
const typeCounts = { roadside: {}, roadside_extended: {}, nearby: {}, contextual: {} };
for (const p of projected) {
  const cls =
    p.distanceToRoad <= 150 ? 'roadside' :
    p.distanceToRoad <= 400 ? 'roadside_extended' :
    p.distanceToRoad <= 800 ? 'nearby' : 'contextual';
  counts[cls]++;
  typeCounts[cls][p.type] = (typeCounts[cls][p.type] || 0) + 1;
}
console.log('\nClassification summary (thresholds: 150/400/800m):');
for (const [cls, n] of Object.entries(counts)) {
  console.log(`  ${cls.padEnd(20)} ${n}  ${JSON.stringify(typeCounts[cls])}`);
}
