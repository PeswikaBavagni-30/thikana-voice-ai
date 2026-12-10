#!/usr/bin/env node
/**
 * Pre-loads city corridors into data/corridors/ using the on-demand generator.
 *
 *   node scripts/seed-cities.mjs                 all cities, skip corridors already on disk
 *   node scripts/seed-cities.mjs bengaluru pune  only these cities
 *   node scripts/seed-cities.mjs --force         regenerate even if present
 *
 * Ends are approximate points on each road; OSRM snaps the route onto the real highway.
 * Every generated corridor is verified:false until someone reviews it in /admin.
 * Uses public OSRM / Overpass servers: it pauses between corridors to stay polite.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadDataset } from '../server/dataLoader.js';
import { initCorridors } from '../server/corridors.js';
import { generateCorridor } from '../server/corridorGenerator.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');

const p = (lat, lon, label) => ({ lat, lon, label });

export const CITY_CORRIDORS = [
  // Hyderabad (the Dr. Manmohan Singh Flyover default corridor already exists)
  { city: 'Hyderabad', name: 'ORR Narsingi–Shamshabad', from: p(17.3880, 78.3540, 'Narsingi'), to: p(17.2400, 78.4290, 'Shamshabad'), aliases: ['orr', 'outer ring road', 'narsingi', 'shamshabad'] },
  { city: 'Hyderabad', name: 'NH44 Bowenpally–Medchal', from: p(17.4700, 78.4850, 'Bowenpally'), to: p(17.6290, 78.4810, 'Medchal'), aliases: ['nh44', 'nh 44', 'medchal highway', 'kompally', 'bowenpally'] },
  { city: 'Hyderabad', name: 'NH65 LB Nagar–Hayathnagar', from: p(17.3457, 78.5522, 'LB Nagar'), to: p(17.3290, 78.6040, 'Hayathnagar'), aliases: ['nh65', 'nh 65', 'lb nagar', 'hayathnagar'] },
  { city: 'Hyderabad', name: 'Uppal–Ghatkesar Road', from: p(17.4010, 78.5590, 'Uppal'), to: p(17.4500, 78.6850, 'Ghatkesar'), aliases: ['warangal highway', 'nh163', 'uppal', 'ghatkesar'] },
  // Bengaluru
  { city: 'Bengaluru', name: 'Hosur Road', from: p(12.9172, 77.6229, 'Silk Board'), to: p(12.8452, 77.6602, 'Electronic City'), aliases: ['hosur road', 'silk board', 'electronic city', 'bommanahalli'] },
  { city: 'Bengaluru', name: 'Airport Road NH44', from: p(13.0358, 77.5970, 'Hebbal'), to: p(13.1986, 77.7066, 'Kempegowda Airport'), aliases: ['bellary road', 'airport road bengaluru', 'hebbal', 'yelahanka', 'kia'] },
  { city: 'Bengaluru', name: 'Tumakuru Road NH48', from: p(13.0280, 77.5400, 'Yeshwanthpur'), to: p(13.0990, 77.3930, 'Nelamangala'), aliases: ['tumkur road', 'tumakuru road', 'nelamangala', 'peenya'] },
  { city: 'Bengaluru', name: 'Mysuru Road', from: p(12.9460, 77.5250, 'Nayandahalli'), to: p(12.9080, 77.4820, 'Kengeri'), aliases: ['mysore road', 'mysuru road', 'kengeri', 'nayandahalli'] },
  { city: 'Bengaluru', name: 'Outer Ring Road Silk Board–KR Puram', from: p(12.9172, 77.6229, 'Silk Board'), to: p(13.0050, 77.6950, 'KR Puram'), aliases: ['orr bengaluru', 'marathahalli', 'bellandur', 'kr puram'] },
  // Chennai
  { city: 'Chennai', name: 'GST Road', from: p(13.0070, 80.2130, 'Guindy'), to: p(12.9250, 80.1170, 'Tambaram'), aliases: ['gst road', 'grand southern trunk', 'tambaram', 'guindy', 'pallavaram'] },
  { city: 'Chennai', name: 'OMR', from: p(13.0060, 80.2470, 'Madhya Kailash'), to: p(12.8270, 80.2190, 'Siruseri'), aliases: ['omr', 'old mahabalipuram road', 'it corridor', 'sholinganallur'] },
  { city: 'Chennai', name: 'NH48 Koyambedu–Sriperumbudur', from: p(13.0700, 80.1950, 'Koyambedu'), to: p(12.9680, 79.9420, 'Sriperumbudur'), aliases: ['poonamallee', 'bengaluru highway chennai', 'sriperumbudur'] },
  // Mumbai
  { city: 'Mumbai', name: 'Western Express Highway', from: p(19.0550, 72.8410, 'Bandra'), to: p(19.2560, 72.8670, 'Dahisar'), aliases: ['western express highway', 'weh', 'andheri', 'borivali', 'dahisar'] },
  { city: 'Mumbai', name: 'Eastern Express Highway', from: p(19.0400, 72.8640, 'Sion'), to: p(19.1970, 72.9750, 'Thane'), aliases: ['eastern express highway', 'eeh', 'ghatkopar', 'mulund', 'thane'] },
  { city: 'Mumbai', name: 'Mumbai–Pune Expressway (Kalamboli–Khalapur)', from: p(19.0310, 73.1000, 'Kalamboli'), to: p(18.8300, 73.2800, 'Khalapur'), aliases: ['expressway', 'mumbai pune expressway', 'khalapur', 'kalamboli'] },
  // Delhi NCR
  { city: 'Delhi NCR', name: 'NH48 Dhaula Kuan–Gurugram', from: p(28.5920, 77.1610, 'Dhaula Kuan'), to: p(28.4720, 77.0720, 'IFFCO Chowk'), aliases: ['nh48 delhi', 'gurgaon highway', 'gurugram', 'mahipalpur', 'iffco chowk'] },
  { city: 'Delhi NCR', name: 'NH44 Mukarba Chowk–Kundli', from: p(28.7320, 77.1550, 'Mukarba Chowk'), to: p(28.8780, 77.1210, 'Kundli'), aliases: ['gt karnal road', 'nh44 delhi', 'kundli', 'alipur'] },
  { city: 'Delhi NCR', name: 'DND Ashram–Noida', from: p(28.5710, 77.2580, 'Ashram'), to: p(28.5700, 77.3260, 'Noida Sector 18'), aliases: ['dnd', 'dnd flyway', 'noida', 'ashram'] },
  // Pune
  { city: 'Pune', name: 'NH48 Katraj–Khed Shivapur', from: p(18.4530, 73.8580, 'Katraj'), to: p(18.3290, 73.8640, 'Khed Shivapur'), aliases: ['katraj', 'satara road', 'khed shivapur', 'bengaluru highway pune'] },
  { city: 'Pune', name: 'Wakad–Dehu Road', from: p(18.5980, 73.7620, 'Wakad'), to: p(18.6820, 73.7330, 'Dehu Road'), aliases: ['wakad', 'dehu road', 'old mumbai highway', 'ravet'] },
];

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const cities = args.filter((a) => !a.startsWith('--')).map((a) => a.toLowerCase());
  const todo = CITY_CORRIDORS.filter((c) => !cities.length || cities.some((x) => c.city.toLowerCase().includes(x)));

  initCorridors(loadDataset(DATA, { log: false }), DATA);
  const results = [];
  for (const [i, spec] of todo.entries()) {
    const id = `${spec.city} ${spec.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    if (!force && fs.existsSync(path.join(DATA, 'corridors', id, 'road.json'))) {
      console.log(`· ${spec.city} / ${spec.name}: already present, skipped`);
      continue;
    }
    process.stdout.write(`→ [${i + 1}/${todo.length}] ${spec.city} / ${spec.name} … `);
    try {
      const r = await generateCorridor(spec, { dataDir: DATA });
      console.log(`ok: ${r.landmarks} landmarks, ${r.roadPoints} road points (${r.roadSource})`);
      results.push({ ...spec, ok: true, ...r });
    } catch (e) {
      console.log(`FAILED: ${e.message}`);
      results.push({ ...spec, ok: false, error: e.message });
    }
    await new Promise((r) => setTimeout(r, 3000)); // be polite to public OSRM/Overpass
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\nDone: ${results.length - failed.length} generated, ${failed.length} failed.`);
  if (failed.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
