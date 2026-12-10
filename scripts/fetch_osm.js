import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { labelRoadEnds } from '../client/src/voice/places.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const TYPE_FALLBACK_NAMES = {
  petrol_pump: 'Unnamed Petrol Pump',
  school: 'Unnamed School',
  college: 'Unnamed College',
  temple: 'Unnamed Hindu Temple',
  hospital: 'Unnamed Hospital',
  bus_stop: 'Unnamed Bus Stop',
  junction: 'Unnamed Junction',
  landmark: 'Unnamed Public Landmark',
};

/**
 * Parses CLI arguments for bounding box (south,west,north,east) and road identifier (ref or name).
 * Supports:
 *   node scripts/fetch_osm.js 17.20,78.36,17.34,78.46 NH44
 *   node scripts/fetch_osm.js 17.20,78.36,17.34,78.46 "Dr.Manmohan Singh Flyover"
 *   node scripts/fetch_osm.js 17.20 78.36 17.34 78.46 NH44
 *   node scripts/fetch_osm.js --bbox 17.20,78.36,17.34,78.46 --ref NH44
 *   node scripts/fetch_osm.js --bbox 17.17,78.29,17.35,78.47 --name "Dr.Manmohan Singh Flyover"
 *
 * @param {string[]} argv
 * @returns {{ south: number, west: number, north: number, east: number, ref: string, name?: string }}
 */
export function parseCliArgs(argv) {
  let bboxRaw = null;
  let ref = null;
  let name = null;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      throw new Error('HELP');
    }
    if (arg === '--bbox' && argv[i + 1]) {
      bboxRaw = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--bbox=')) {
      bboxRaw = arg.slice('--bbox='.length);
    } else if (arg === '--ref' && argv[i + 1]) {
      ref = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--ref=')) {
      ref = arg.slice('--ref='.length);
    } else if (arg === '--name' && argv[i + 1]) {
      name = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--name=')) {
      name = arg.slice('--name='.length);
    } else {
      positional.push(arg);
    }
  }

  let coords;
  if (bboxRaw) {
    coords = bboxRaw.split(',').map((v) => Number(v.trim()));
    if (!ref && !name && positional.length > 0) {
      ref = positional.join(' ').trim();
    }
  } else if (positional.length === 2 && positional[0].includes(',')) {
    coords = positional[0].split(',').map((v) => Number(v.trim()));
    ref = positional[1].trim();
  } else if (positional.length >= 5) {
    coords = positional.slice(0, 4).map((v) => Number(v));
    ref = positional.slice(4).join(' ').trim();
  }

  if (!coords || coords.length !== 4 || coords.some((n) => !Number.isFinite(n))) {
    throw new Error(
      'Invalid or missing bounding box. Expected south,west,north,east (e.g. 17.20,78.36,17.34,78.46).'
    );
  }

  const [south, west, north, east] = coords;
  if (south < -90 || north > 90 || west < -180 || east > 180) {
    throw new Error('Bounding box coordinates out of valid geographic range.');
  }
  if (south >= north || west >= east) {
    throw new Error(
      `Invalid bounding box order: south (${south}) must be < north (${north}) and west (${west}) must be < east (${east}).`
    );
  }

  const hasId = (ref && ref.length > 0) || (name && name.length > 0);
  if (!hasId) {
    throw new Error('Missing highway ref or road name argument (e.g. NH44 or "Dr.Manmohan Singh Flyover").');
  }

  const out = { south, west, north, east, ref: ref || name };
  if (name) out.name = name;
  return out;
}

/**
 * Returns true if the identifier looks like a short highway ref code (e.g. "NH44", "NH 44", "SH-1").
 * Road names like "Dr.Manmohan Singh Flyover" return false so Overpass matches by name as well as ref.
 */
export function looksLikeHighwayRef(value) {
  return /^[A-Za-z]{1,5}\s*-?\s*\d+[A-Za-z]?$/.test(String(value || '').trim());
}

/**
 * Builds a flexible Overpass regex matching highway refs with optional spacing
 * (e.g., "NH44" matches "NH44", "NH 44", or semicolon-delimited multi-refs).
 *
 * @param {string} ref
 * @returns {string}
 */
export function buildRefRegex(ref) {
  const escaped = ref.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flexibleSpace = escaped.replace(/\s+/g, '\\s*').replace(/([A-Za-z])(\d)/g, '$1\\s*$2');
  return `(^|;\\s*)${flexibleSpace}(\\s*$|;)`;
}

/**
 * Builds a flexible Overpass regex for highway names (handles optional space after periods
 * such as "Dr.Manmohan" vs "Dr. Manmohan").
 */
export function buildNameRegex(name) {
  const escaped = String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return escaped.replace(/\\\./g, '\\.?\\s*').replace(/\s+/g, '\\s+');
}

/**
 * Builds the Overpass QL query for corridor landmarks (nodes, ways, relations)
 * and matching highway ways (matching by ref, name, or both when appropriate).
 *
 * @param {{ south: number, west: number, north: number, east: number, ref: string, name?: string }} params
 * @returns {string}
 */
export function buildOverpassQuery({ south, west, north, east, ref, name }) {
  const bbox = `${south},${west},${north},${east}`;
  const roadClauses = [];

  if (name) {
    roadClauses.push(`  way["highway"]["name"~"${buildNameRegex(name)}",i](${bbox});`);
  }
  if (ref && looksLikeHighwayRef(ref)) {
    roadClauses.push(`  way["highway"]["ref"~"${buildRefRegex(ref)}",i](${bbox});`);
  } else if (ref && !name) {
    // Identifier is a road name (e.g. "Dr.Manmohan Singh Flyover") — query both name and ref.
    roadClauses.push(`  way["highway"]["name"~"${buildNameRegex(ref)}",i](${bbox});`);
    roadClauses.push(`  way["highway"]["ref"~"${buildRefRegex(ref)}",i](${bbox});`);
  }

  return `
[out:json][timeout:60];
(
  nwr["amenity"="fuel"](${bbox});
  nwr["amenity"="school"](${bbox});
  nwr["amenity"="college"](${bbox});
  nwr["amenity"="university"](${bbox});
  nwr["amenity"="place_of_worship"]["religion"="hindu"](${bbox});
  nwr["amenity"="place_of_worship"]["name"](${bbox});
  nwr["amenity"="hospital"](${bbox});
  nwr["amenity"="clinic"](${bbox});
  nwr["highway"="bus_stop"](${bbox});
  nwr["public_transport"="stop_position"]["bus"="yes"](${bbox});
  nwr["amenity"="bus_station"](${bbox});
  node["highway"="motorway_junction"](${bbox});
  nwr["junction"]["name"](${bbox});
  nwr["amenity"="police"]["name"](${bbox});
  nwr["amenity"="marketplace"]["name"](${bbox});
  nwr["railway"="station"]["name"](${bbox});
);
out center tags;
(
${roadClauses.join('\n')}
);
out body;
>;
out skel qt;
`.trim();
}

/**
 * Classifies an Overpass element into one of the supported landmark types.
 *
 * @param {Record<string, string>} tags
 * @returns {'petrol_pump' | 'school' | 'temple' | 'hospital' | 'bus_stop' | 'junction' | 'landmark' | null}
 */
function classifyLandmark(tags = {}) {
  if (tags.amenity === 'fuel') return 'petrol_pump';
  if (tags.amenity === 'school' || tags.amenity === 'college' || tags.amenity === 'university') return 'school';
  if (tags.amenity === 'place_of_worship' && tags.religion === 'hindu') return 'temple';
  if (tags.amenity === 'place_of_worship' && tags.name) return 'landmark';
  if (tags.amenity === 'hospital' || tags.amenity === 'clinic') return 'hospital';
  if (
    tags.highway === 'bus_stop' ||
    tags.amenity === 'bus_station' ||
    (tags.public_transport === 'stop_position' && tags.bus === 'yes')
  ) {
    return 'bus_stop';
  }
  if (tags.highway === 'motorway_junction' || (tags.junction && tags.name)) return 'junction';
  if (
    tags.name &&
    (tags.amenity === 'police' || tags.amenity === 'marketplace' || tags.railway === 'station')
  ) {
    return 'landmark';
  }
  return null;
}

/**
 * Extracts a usable display name from OSM tags without inventing real names.
 *
 * @param {Record<string, string>} tags
 * @param {string} type
 * @returns {{ name: string, nameIsFallback: boolean }}
 */
function resolveLandmarkName(tags = {}, type) {
  const candidates = [
    tags.name,
    tags['name:en'],
    tags['name:hi'],
    tags['name:te'],
    tags.brand,
    tags.operator,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return { name: candidate.trim(), nameIsFallback: false };
    }
  }

  const fallbackKey =
    tags.amenity === 'college' || tags.amenity === 'university' ? 'college' : type;
  return {
    name: TYPE_FALLBACK_NAMES[fallbackKey] || 'Unnamed Landmark',
    nameIsFallback: true,
  };
}

function isValidCoord(lat, lon) {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

function extractElementCoords(el, nodeCoords) {
  if (isValidCoord(el.lat, el.lon)) {
    return { lat: el.lat, lon: el.lon };
  }
  if (isValidCoord(el.center?.lat, el.center?.lon)) {
    return { lat: el.center.lat, lon: el.center.lon };
  }
  if (el.bounds && isValidCoord(el.bounds.minlat, el.bounds.minlon) && isValidCoord(el.bounds.maxlat, el.bounds.maxlon)) {
    return {
      lat: (el.bounds.minlat + el.bounds.maxlat) / 2,
      lon: (el.bounds.minlon + el.bounds.maxlon) / 2,
    };
  }
  if (Array.isArray(el.nodes) && el.nodes.length > 0) {
    let sumLat = 0;
    let sumLon = 0;
    let count = 0;
    for (const nid of el.nodes) {
      const c = nodeCoords.get(nid);
      if (c && isValidCoord(c.lat, c.lon)) {
        sumLat += c.lat;
        sumLon += c.lon;
        count += 1;
      }
    }
    if (count > 0) {
      return { lat: sumLat / count, lon: sumLon / count };
    }
  }
  return null;
}

function approxDistMeters(a, b) {
  const kx = 111320 * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * kx);
}

/**
 * Deduplicates near-identical landmarks (e.g., an OSM node and enclosing way for the same POI).
 * Keeps named entries over fallback-named entries.
 */
export function deduplicateLandmarks(landmarks, proximityMeters = 25) {
  const out = [];
  for (const lm of landmarks) {
    const existingIdx = out.findIndex((prev) => {
      if (prev.id === lm.id) return true;
      if (prev.type !== lm.type) return false;
      if (approxDistMeters(prev, lm) > proximityMeters) return false;
      const aName = prev.name.toLowerCase();
      const bName = lm.name.toLowerCase();
      return aName === bName || prev.nameIsFallback || lm.nameIsFallback;
    });

    if (existingIdx === -1) {
      out.push(lm);
    } else {
      const prev = out[existingIdx];
      // Prefer explicit name over fallback name when merging node+way duplicates.
      if (prev.nameIsFallback && !lm.nameIsFallback) {
        out[existingIdx] = lm;
      }
    }
  }
  return out;
}

/**
 * Orders disconnected/segmented OSM highway ways into a continuous polyline
 * by matching shared node IDs end-to-end and selecting the longest continuous chain.
 *
 * @param {Array<{ id: number, nodes?: number[], tags?: Record<string, string> }>} ways
 * @param {Map<number, { lat: number, lon: number }>} nodeCoords
 * @param {string} fallbackName
 * @returns {{ name: string, points: [number, number][] }}
 */
export function buildOrderedRoad(ways, nodeCoords, fallbackName) {
  const validWays = ways.filter((w) => Array.isArray(w.nodes) && w.nodes.length >= 2);
  if (validWays.length === 0) {
    return { name: fallbackName, points: [] };
  }

  const remaining = validWays.map((w) => [...w.nodes]);
  const chains = [];

  while (remaining.length > 0) {
    const chain = remaining.shift();
    let extended = true;

    while (extended) {
      extended = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];

      for (let i = 0; i < remaining.length; i += 1) {
        const seg = remaining[i];
        const segStart = seg[0];
        const segEnd = seg[seg.length - 1];

        if (segStart === tail) {
          chain.push(...seg.slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        }
        if (segEnd === tail) {
          chain.push(...seg.slice(0, -1).reverse());
          remaining.splice(i, 1);
          extended = true;
          break;
        }
        if (segEnd === head) {
          chain.unshift(...seg.slice(0, -1));
          remaining.splice(i, 1);
          extended = true;
          break;
        }
        if (segStart === head) {
          chain.unshift(...seg.slice(1).reverse());
          remaining.splice(i, 1);
          extended = true;
          break;
        }
      }
    }

    chains.push(chain);
  }

  // Pick the longest connected chain (prevents zig-zagging across dual carriageways)
  chains.sort((a, b) => b.length - a.length);
  const primaryChain = chains[0];

  const points = [];
  for (const nodeId of primaryChain) {
    const coord = nodeCoords.get(nodeId);
    if (!coord) continue;
    const lat = Number(coord.lat.toFixed(6));
    const lon = Number(coord.lon.toFixed(6));
    const prev = points[points.length - 1];
    if (!prev || prev[0] !== lat || prev[1] !== lon) {
      points.push([lat, lon]);
    }
  }

  // Orient deterministically from south-to-north (or west-to-east for east-west corridors)
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    const dLat = last[0] - first[0];
    const dLon = last[1] - first[1];
    if ((Math.abs(dLat) >= Math.abs(dLon) && dLat < 0) || (Math.abs(dLon) > Math.abs(dLat) && dLon < 0)) {
      points.reverse();
    }
  }

  const nameCounts = new Map();
  for (const w of validWays) {
    const rawName = w.tags?.name?.trim();
    if (rawName && !/^flyover$/i.test(rawName)) {
      nameCounts.set(rawName, (nameCounts.get(rawName) || 0) + 1);
    }
  }
  const topName = [...nameCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const roadName = topName || fallbackName;

  return { name: roadName, points };
}

/**
 * Transforms a raw Overpass JSON payload into normalized landmarks and ordered road polyline.
 * Handles nodes, ways, and relations, validates coordinates, preserves missing-name honesty,
 * deduplicates overlapping node/way POIs, and attaches data-source metadata.
 *
 * @param {{ elements?: Array<any> }} overpassJson
 * @param {string} roadIdentifier
 * @param {{ retrievedAt?: string }} [options]
 * @returns {{ landmarks: Array<any>, road: { name: string, points: [number, number][], source: string, retrievedAt: string } }}
 */
export function transformOverpassResponse(overpassJson, roadIdentifier, options = {}) {
  const elements = Array.isArray(overpassJson?.elements) ? overpassJson.elements : [];
  const retrievedAt = options.retrievedAt || new Date().toISOString();

  const nodeCoords = new Map();
  const highwayWays = [];
  const landmarksMap = new Map();

  for (const el of elements) {
    if (el.type === 'node' && isValidCoord(el.lat, el.lon)) {
      nodeCoords.set(el.id, { lat: el.lat, lon: el.lon });
    }
  }

  for (const el of elements) {
    const tags = el.tags || {};
    const landmarkType = classifyLandmark(tags);

    if (landmarkType) {
      const coords = extractElementCoords(el, nodeCoords);
      if (coords) {
        const key = `${el.type}/${el.id}`;
        if (!landmarksMap.has(key)) {
          const { name, nameIsFallback } = resolveLandmarkName(tags, landmarkType);
          const entry = {
            id: key,
            type: landmarkType,
            name,
            lat: Number(coords.lat.toFixed(6)),
            lon: Number(coords.lon.toFixed(6)),
            dataSource: 'osm',
          };
          if (nameIsFallback) entry.nameIsFallback = true;
          if (tags.amenity || tags.highway || tags.railway) {
            entry.osmTag = tags.amenity || tags.highway || tags.railway;
          }
          landmarksMap.set(key, entry);
        }
      }
    }

    if (el.type === 'way' && tags.highway && (tags.ref || tags.name) && Array.isArray(el.nodes)) {
      highwayWays.push(el);
    }
  }

  const landmarks = deduplicateLandmarks(Array.from(landmarksMap.values()));
  const road = buildOrderedRoad(highwayWays, nodeCoords, roadIdentifier);
  Object.assign(road, labelRoadEnds(road.points) || {});
  road.source = 'osm';
  road.retrievedAt = retrievedAt;

  return { landmarks, road };
}

/**
 * Queries the OpenStreetMap Overpass API with explicit error, timeout, and rate-limit handling.
 *
 * @param {string} query
 * @param {{ fetchFn?: typeof fetch, urls?: string[], timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function queryOverpass(
  query,
  {
    fetchFn = fetch,
    urls = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : DEFAULT_OVERPASS_URLS,
    timeoutMs = 55000,
    rounds = 3,
    backoffMs = Number(process.env.OVERPASS_BACKOFF_MS ?? 4000),
  } = {}
) {
  let lastError = null;

  // Public servers are often busy: try every mirror, then back off and try them all again.
  for (let round = 0; round < rounds; round += 1) {
    if (round > 0) await new Promise((r) => setTimeout(r, backoffMs * round));
  for (const url of urls) {
    let response;
    try {
      response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'Thikana-Prototype/0.3 (emergency-dispatch-research)',
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        lastError = new Error(
          `Overpass API request timed out (${url}). Try a smaller bounding box or retry shortly.`
        );
        continue;
      }
      lastError = new Error(`Network error while contacting Overpass API (${url}): ${error.message}`);
      continue;
    }

    if (response.status === 429) {
      const retryAfter = response.headers?.get?.('retry-after');
      lastError = new Error(
        `Overpass API rate limit exceeded (HTTP 429) at ${url}.${retryAfter ? ` Retry after ${retryAfter}s.` : ' Wait a minute and retry.'}`
      );
      continue;
    }

    if (response.status === 504 || response.status === 503 || response.status === 502) {
      lastError = new Error(
        `Overpass API is busy or timed out (HTTP ${response.status}) at ${url}.`
      );
      continue;
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      lastError = new Error(
        `Overpass API returned HTTP ${response.status} from ${url}: ${bodyText.slice(0, 240) || response.statusText}`
      );
      continue;
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      lastError = new Error(`Failed to parse Overpass API JSON response from ${url}: ${error.message}`);
      continue;
    }

    if (!data || !Array.isArray(data.elements)) {
      lastError = new Error(`Overpass API returned an empty or malformed response from ${url}.`);
      continue;
    }

    if (data.remark && /error|timeout|memory/i.test(data.remark)) {
      lastError = new Error(`Overpass API reported an error from ${url}: ${data.remark}`);
      continue;
    }

    return data;
  }
  }

  throw lastError || new Error('Failed to query Overpass API.');
}

function roadBounds(points = []) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [lat, lon] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  return { minLat, maxLat, minLon, maxLon };
}

/**
 * Safely writes refreshed OSM data to disk without ever overwriting valid existing
 * road or landmark data with an empty/failed response or a different corridor.
 */
export function saveFetchedDataset({ dataDir, landmarks, road, force = false }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const landmarksPath = path.join(dataDir, 'landmarks.json');
  const roadPath = path.join(dataDir, 'road.json');

  const existingRoad = fs.existsSync(roadPath)
    ? JSON.parse(fs.readFileSync(roadPath, 'utf8'))
    : null;
  const existingLandmarks = fs.existsSync(landmarksPath)
    ? JSON.parse(fs.readFileSync(landmarksPath, 'utf8'))
    : null;

  let wroteRoad = false;
  let wroteLandmarks = false;

  if (!Array.isArray(road?.points) || road.points.length === 0) {
    if (Array.isArray(existingRoad?.points) && existingRoad.points.length > 0) {
      console.warn('[fetch_osm] Preserving existing road.json because fetched road had 0 points.');
    } else {
      throw new Error('Fetched road has 0 points and no existing road.json fallback exists.');
    }
  } else {
    // Guard against silently replacing the configured corridor with a distant road.
    if (!force && Array.isArray(existingRoad?.points) && existingRoad.points.length > 0) {
      const oldMid = existingRoad.points[Math.floor(existingRoad.points.length / 2)];
      const newMid = road.points[Math.floor(road.points.length / 2)];
      const shiftM = approxDistMeters({ lat: oldMid[0], lon: oldMid[1] }, { lat: newMid[0], lon: newMid[1] });
      if (shiftM > 15000) {
        throw new Error(
          `Refusing to replace existing corridor "${existingRoad.name}" with "${road.name}" (${Math.round(shiftM / 1000)}km away). Pass --force to override.`
        );
      }
    }
    fs.writeFileSync(roadPath, `${JSON.stringify(road, null, 2)}\n`, 'utf8');
    wroteRoad = true;
  }

  if (!Array.isArray(landmarks) || landmarks.length === 0) {
    if (Array.isArray(existingLandmarks) && existingLandmarks.length > 0) {
      console.warn('[fetch_osm] Preserving existing landmarks.json because fetched response had 0 landmarks.');
    } else {
      throw new Error('Fetched 0 landmarks and no existing landmarks.json fallback exists.');
    }
  } else {
    fs.writeFileSync(landmarksPath, `${JSON.stringify(landmarks, null, 2)}\n`, 'utf8');
    wroteLandmarks = true;
  }

  return { landmarksPath, roadPath, wroteLandmarks, wroteRoad };
}

function printUsage() {
  console.log(`Usage:
  node scripts/fetch_osm.js <south,west,north,east> <road_name_or_ref>
  node scripts/fetch_osm.js --bbox <south,west,north,east> --ref <highway_ref>
  node scripts/fetch_osm.js --bbox <south,west,north,east> --name <road_name>

Example:
  node scripts/fetch_osm.js 17.17,78.29,17.35,78.47 "Dr.Manmohan Singh Flyover"`);
}

async function main() {
  let params;
  try {
    params = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    if (error.message === 'HELP') {
      printUsage();
      process.exit(0);
    }
    console.error(`[fetch_osm] Error: ${error.message}`);
    printUsage();
    process.exit(1);
  }

  const roadLabel = params.name || params.ref;
  console.log(
    `[fetch_osm] Querying Overpass API for bbox=${params.south},${params.west},${params.north},${params.east}, road="${roadLabel}"...`
  );

  const query = buildOverpassQuery(params);
  const raw = await queryOverpass(query);
  const retrievedAt = new Date().toISOString();
  const { landmarks, road } = transformOverpassResponse(raw, roadLabel, { retrievedAt });

  const dataDir = path.join(ROOT_DIR, 'data');
  const force = process.argv.includes('--force');
  const saved = saveFetchedDataset({ dataDir, landmarks, road, force });

  console.log(`[fetch_osm] Source: OpenStreetMap Overpass API · Retrieved: ${retrievedAt}`);
  if (saved.wroteLandmarks) {
    console.log(`[fetch_osm] Wrote ${landmarks.length} landmarks -> ${saved.landmarksPath}`);
  }
  if (saved.wroteRoad) {
    console.log(`[fetch_osm] Wrote road "${road.name}" (${road.points.length} ordered points) -> ${saved.roadPath}`);
  }

  if (landmarks.length === 0) {
    console.warn('[fetch_osm] Warning: 0 matching landmarks found in the given bounding box.');
  }
  if (road.points.length === 0) {
    console.warn(`[fetch_osm] Warning: 0 highway ways matched "${roadLabel}" in the given bounding box.`);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  main().catch((error) => {
    console.error(`[fetch_osm] Failed: ${error.message}`);
    process.exit(1);
  });
}
