import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SAMPLE_ROAD_NAME = 'SAMPLE Highway Corridor (Synthetic NH-44 Demo)';

const LANDMARK_TEMPLATES = [
  { type: 'petrol_pump', names: [
    'SAMPLE IndianOil Petrol Pump (1st Bunk)',
    'SAMPLE Bharat Petroleum Highway Bunk',
    'SAMPLE HPCL Petrol Pump (2nd Bunk)',
    'SAMPLE Reliance Fuel Station',
    'SAMPLE Nayara Energy Diesel Bunk',
    'SAMPLE IndianOil Kisan Seva Kendra',
    'SAMPLE BPCL Highway Express Pump',
    'SAMPLE HP Petrol Bunk Crossroad',
    'SAMPLE Shell Highway Fuel Stop',
    'SAMPLE IndianOil Bypass Bunk',
  ]},
  { type: 'school', names: [
    'SAMPLE Zilla Parishad High School',
    'SAMPLE Government Primary School',
    'SAMPLE Kendriya Vidyalaya Highway Campus',
    'SAMPLE Mandal Parishad Upper Primary School',
    'SAMPLE Saraswati Vidya Mandir School',
    'SAMPLE St. Marys High School',
    'SAMPLE Telangana Model School',
    'SAMPLE Sri Sai Public School',
    'SAMPLE Vivekananda Junior College & School',
    'SAMPLE Navodaya Vidyalaya Gate School',
  ]},
  { type: 'temple', names: [
    'SAMPLE Sri Hanuman Temple Arch',
    'SAMPLE Pochamma Talli Gudi',
    'SAMPLE Shiva Mandir Junction',
    'SAMPLE Venkateswara Swamy Temple',
    'SAMPLE Durga Mata Temple',
    'SAMPLE Sai Baba Mandir',
    'SAMPLE Ganesh Gudi Corner',
    'SAMPLE Mallikarjuna Swamy Temple',
    'SAMPLE Anjaneya Swamy Gudi',
    'SAMPLE Ramalayam Village Temple',
  ]},
];

/**
 * Generates a gently curved synthetic road polyline (35 points, ~16 km)
 * and 30 clearly labelled SAMPLE landmarks distributed along it.
 *
 * @returns {{ road: { name: string, label: string, points: [number, number][] }, landmarks: Array<{ id: string, type: string, name: string, lat: number, lon: number }> }}
 */
export function buildSampleDataset() {
  const numRoadPoints = 35;
  const startLat = 17.21;
  const endLat = 17.35;
  const baseLon = 78.385;

  const points = [];
  for (let i = 0; i < numRoadPoints; i += 1) {
    const t = i / (numRoadPoints - 1);
    const lat = startLat + (endLat - startLat) * t;
    // Gentle S-curve synthetic highway corridor
    const lon = baseLon + 0.035 * t + 0.008 * Math.sin(t * Math.PI * 1.6);
    points.push([Number(lat.toFixed(6)), Number(lon.toFixed(6))]);
  }

  const landmarks = [];
  const totalLandmarks = 30;

  for (let i = 0; i < totalLandmarks; i += 1) {
    const group = LANDMARK_TEMPLATES[i % LANDMARK_TEMPLATES.length];
    const nameIndex = Math.floor(i / LANDMARK_TEMPLATES.length);
    const name = group.names[nameIndex % group.names.length];

    // Place each landmark near a fractional position along the synthetic road
    const t = (i + 0.5) / totalLandmarks;
    const roadFloatIdx = t * (points.length - 1);
    const idxA = Math.floor(roadFloatIdx);
    const idxB = Math.min(idxA + 1, points.length - 1);
    const frac = roadFloatIdx - idxA;

    const baseLat = points[idxA][0] + (points[idxB][0] - points[idxA][0]) * frac;
    const baseLonPos = points[idxA][1] + (points[idxB][1] - points[idxA][1]) * frac;

    // Alternate left/right side of the road (~80m-220m lateral offset)
    const side = i % 2 === 0 ? 1 : -1;
    const lateralLonOffset = side * (0.0008 + (i % 3) * 0.0004);
    const slightLatOffset = ((i % 5) - 2) * 0.00015;

    landmarks.push({
      id: `sample-${group.type}-${String(i + 1).padStart(2, '0')}`,
      type: group.type,
      name,
      lat: Number((baseLat + slightLatOffset).toFixed(6)),
      lon: Number((baseLonPos + lateralLonOffset).toFixed(6)),
    });
  }

  return {
    road: {
      name: SAMPLE_ROAD_NAME,
      label: 'SAMPLE',
      points,
    },
    landmarks,
  };
}

/**
 * Writes the synthetic sample dataset into data/sample/landmarks.json and data/sample/road.json.
 *
 * @param {string} [outputDir]
 */
export function writeSampleDataset(outputDir = path.join(ROOT_DIR, 'data', 'sample')) {
  fs.mkdirSync(outputDir, { recursive: true });
  const { road, landmarks } = buildSampleDataset();

  const landmarksPath = path.join(outputDir, 'landmarks.json');
  const roadPath = path.join(outputDir, 'road.json');

  fs.writeFileSync(landmarksPath, `${JSON.stringify(landmarks, null, 2)}\n`, 'utf8');
  fs.writeFileSync(roadPath, `${JSON.stringify(road, null, 2)}\n`, 'utf8');

  return { landmarksPath, roadPath, landmarkCount: landmarks.length, roadPointCount: road.points.length };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  const result = writeSampleDataset();
  console.log(
    `[make_sample] Generated SAMPLE dataset: ${result.landmarkCount} landmarks -> ${result.landmarksPath}; ${result.roadPointCount} road points -> ${result.roadPath}`
  );
}
