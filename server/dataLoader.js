import fs from 'node:fs';
import path from 'node:path';
import { roadEndLabels } from '../client/src/voice/places.js';
import { setRoadEndLabels } from './parser.js';
import { projectLandmarksOntoRoad } from './resolver.js';

/**
 * Relevance classification thresholds (meters from road centreline).
 *
 * Geographic proximity only — does not prove road accessibility, visibility,
 * or physical connectivity across service roads/medians.
 *
 *   ROADSIDE_M          — 0–150m; eligible for primary candidate selection
 *   ROADSIDE_EXTENDED_M — >150–400m; eligible only under explicit matching conditions,
 *                         with greater uncertainty than roadside
 *   NEARBY_M            — >400–800m; supporting landmark only, never primary pin
 *   > NEARBY_M          — contextual; clarification context only, never primary or spatial anchor
 */
export const RELEVANCE_THRESHOLDS = {
  ROADSIDE_M: 150,
  ROADSIDE_EXTENDED_M: 400,
  NEARBY_M: 800,
};

export const RELEVANCE_CLASSES = {
  ROADSIDE: 'roadside',
  ROADSIDE_EXTENDED: 'roadside_extended',
  NEARBY: 'nearby',
  CONTEXTUAL: 'contextual',
};

export const LANDMARK_ROLES = {
  PRIMARY: 'primary',
  PRIMARY_EXTENDED: 'primary_extended',
  SUPPORTING: 'supporting',
  CLARIFICATION_ONLY: 'clarification_only',
};

/**
 * Resolves relevance thresholds from optional env/overrides while preserving defaults.
 */
export function getRelevanceThresholds(overrides = {}, env = process.env) {
  const num = (val, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    ROADSIDE_M: num(overrides.ROADSIDE_M ?? env.THIKANA_ROADSIDE_M, RELEVANCE_THRESHOLDS.ROADSIDE_M),
    ROADSIDE_EXTENDED_M: num(
      overrides.ROADSIDE_EXTENDED_M ?? env.THIKANA_ROADSIDE_EXTENDED_M,
      RELEVANCE_THRESHOLDS.ROADSIDE_EXTENDED_M
    ),
    NEARBY_M: num(overrides.NEARBY_M ?? env.THIKANA_NEARBY_M, RELEVANCE_THRESHOLDS.NEARBY_M),
  };
}

/**
 * Landmark data-source tags applied to every landmark at load time.
 *
 *   'osm'        — fetched from OpenStreetMap; real geography, variable quality
 *   'sample'     — synthetic demo data from make_sample.js; not real locations
 *   'dispatcher' — added by dispatcher this session; session-only, not persisted
 */
export const LANDMARK_SOURCE = {
  OSM: 'osm',
  SAMPLE: 'sample',
  DISPATCHER: 'dispatcher',
};

/**
 * Attaches a `dataSource` field to every landmark. Does not mutate originals.
 *
 * @param {Array<object>} landmarks
 * @param {'osm'|'sample'|'dispatcher'} source
 * @returns {Array<object>}
 */
export function tagLandmarkSource(landmarks, source) {
  return landmarks.map((lm) => ({ ...lm, dataSource: lm.dataSource || source }));
}

/**
 * Assigns a relevance class based on distance from the road centreline.
 * This reflects geographic proximity only — not road accessibility, visibility,
 * or whether the landmark is reachable from the highway.
 *
 * @param {number} distanceToRoad  metres
 * @param {{ ROADSIDE_M?: number, ROADSIDE_EXTENDED_M?: number, NEARBY_M?: number }} [thresholds]
 * @returns {'roadside'|'roadside_extended'|'nearby'|'contextual'}
 */
export function assignRelevanceClass(distanceToRoad, thresholds = RELEVANCE_THRESHOLDS) {
  if (distanceToRoad <= thresholds.ROADSIDE_M) return RELEVANCE_CLASSES.ROADSIDE;
  if (distanceToRoad <= thresholds.ROADSIDE_EXTENDED_M) return RELEVANCE_CLASSES.ROADSIDE_EXTENDED;
  if (distanceToRoad <= thresholds.NEARBY_M) return RELEVANCE_CLASSES.NEARBY;
  return RELEVANCE_CLASSES.CONTEXTUAL;
}

/**
 * Maps a relevance class to its explicit runtime role.
 */
export function assignLandmarkRole(relevanceClass) {
  if (relevanceClass === RELEVANCE_CLASSES.ROADSIDE || relevanceClass === undefined) {
    return LANDMARK_ROLES.PRIMARY;
  }
  if (relevanceClass === RELEVANCE_CLASSES.ROADSIDE_EXTENDED) {
    return LANDMARK_ROLES.PRIMARY_EXTENDED;
  }
  if (relevanceClass === RELEVANCE_CLASSES.NEARBY) {
    return LANDMARK_ROLES.SUPPORTING;
  }
  return LANDMARK_ROLES.CLARIFICATION_ONLY;
}

/**
 * Primary-candidate eligibility rules:
 *   roadside          -> eligible as primary candidate
 *   roadside_extended -> conditionally eligible (explicit matching conditions required in resolver)
 *   nearby            -> supporting/anchor use only; NEVER a primary pin
 *   contextual        -> clarification context only; NEVER a primary pin
 *   undefined         -> custom dispatcher pins; treated as primary
 */
export function isPrimaryEligible(relevanceClass) {
  return (
    relevanceClass === RELEVANCE_CLASSES.ROADSIDE ||
    relevanceClass === RELEVANCE_CLASSES.ROADSIDE_EXTENDED ||
    relevanceClass === undefined
  );
}

/**
 * Supporting-anchor eligibility rules:
 *   roadside, roadside_extended, nearby, custom -> usable as spatial anchor/supporting reference
 *   contextual -> NEVER contributes unsupported spatial scoring or anchor matching
 */
export function isSupportingEligible(relevanceClass) {
  return relevanceClass !== RELEVANCE_CLASSES.CONTEXTUAL;
}

/**
 * Applies relevance classification and explicit role assignment to a raw dataset.
 * All landmarks (including contextual) are preserved so clarification can inspect
 * off-corridor context without allowing contextual landmarks to become primary pins
 * or spatial anchors.
 *
 * @param {object} raw
 * @param {{ log?: boolean, thresholds?: object }} options
 */
export function prepareDataset(raw, { log = true, thresholds: thresholdOverrides } = {}) {
  const thresholds = getRelevanceThresholds(thresholdOverrides);
  const road = raw.road;
  const labels = roadEndLabels(road);
  road.endA = labels.endA;
  road.endB = labels.endB;
  setRoadEndLabels(labels);

  // Tag data source first so every landmark carries it throughout the pipeline.
  const tagged = tagLandmarkSource(raw.landmarks, raw.source);

  if (!Array.isArray(road.points) || road.points.length < 2) {
    return {
      ...raw,
      landmarks: tagged.map((lm) => ({
        ...lm,
        role: assignLandmarkRole(lm.relevanceClass),
      })),
      road,
      thresholds,
    };
  }

  // Project to get distanceToRoad for each landmark.
  const { projected } = projectLandmarksOntoRoad(tagged, road);

  // Attach relevanceClass, role, and distanceToRoad to every landmark.
  // Contextual landmarks remain in the dataset strictly for clarification context.
  const landmarks = tagged.map((lm) => {
    const proj = projected.find((p) => p.id === lm.id);
    const dist = proj ? proj.distanceToRoad : Infinity;
    const relevanceClass = assignRelevanceClass(dist, thresholds);
    return {
      ...lm,
      distanceToRoad: dist,
      relevanceClass,
      role: assignLandmarkRole(relevanceClass),
    };
  });

  const classCounts = {};
  const typeByClass = {};
  for (const lm of landmarks) {
    const cls = lm.relevanceClass;
    classCounts[cls] = (classCounts[cls] || 0) + 1;
    if (!typeByClass[cls]) typeByClass[cls] = {};
    typeByClass[cls][lm.type] = (typeByClass[cls][lm.type] || 0) + 1;
  }

  if (log) {
    const contextual = classCounts.contextual || 0;
    console.log(`[thikana-data] landmark classification (${raw.source}):`);
    for (const cls of ['roadside', 'roadside_extended', 'nearby', 'contextual']) {
      const n = classCounts[cls] || 0;
      if (n > 0) {
        console.log(`  ${cls.padEnd(20)} ${n}  ${JSON.stringify(typeByClass[cls] || {})}`);
      }
    }
    console.log(
      `[thikana-data] loaded ${landmarks.length} landmarks (${contextual} contextual kept for clarification-only)`
    );
    if (raw.source === 'sample') {
      console.log(
        '[thikana-data] WARNING: running on SYNTHETIC SAMPLE data — not real geography. ' +
        'Run `npm run fetch-data` to load real OSM landmarks.'
      );
    }
  }

  return {
    ...raw,
    landmarks,
    road,
    thresholds,
    stats: { classCounts, typeByClass },
  };
}

/**
 * Reads and parses a JSON file from disk.
 */
function readJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Loads landmark and road datasets from local disk only.
 * Prefers data/landmarks.json + data/road.json ("osm"),
 * falls back to data/sample/ ("sample").
 *
 * @param {string} dataDir
 * @returns {{
 *   source: 'osm' | 'sample',
 *   landmarks: Array<{
 *     id: string, type: string, name: string,
 *     lat: number, lon: number,
 *     dataSource: string,
 *     distanceToRoad: number,
 *     relevanceClass: 'roadside'|'roadside_extended'|'nearby'|'contextual'
 *   }>,
 *   road: { name: string, points: [number, number][], endA: string, endB: string }
 * }}
 */
export function loadDataset(dataDir, options = {}) {
  return prepareDataset(loadRawDataset(dataDir), options);
}

function loadRawDataset(dataDir) {
  const osmLandmarksPath = path.join(dataDir, 'landmarks.json');
  const osmRoadPath = path.join(dataDir, 'road.json');
  const sampleLandmarksPath = path.join(dataDir, 'sample', 'landmarks.json');
  const sampleRoadPath = path.join(dataDir, 'sample', 'road.json');

  const hasOsmFiles = fs.existsSync(osmLandmarksPath) && fs.existsSync(osmRoadPath);

  if (hasOsmFiles) {
    const landmarks = readJsonFile(osmLandmarksPath);
    const road = readJsonFile(osmRoadPath);
    return {
      source: 'osm',
      landmarks: Array.isArray(landmarks) ? landmarks : [],
      road: road && Array.isArray(road.points) ? road : { name: 'Unknown Road', points: [] },
    };
  }

  if (fs.existsSync(sampleLandmarksPath) && fs.existsSync(sampleRoadPath)) {
    const landmarks = readJsonFile(sampleLandmarksPath);
    const road = readJsonFile(sampleRoadPath);
    return {
      source: 'sample',
      landmarks: Array.isArray(landmarks) ? landmarks : [],
      road: road && Array.isArray(road.points) ? road : { name: 'SAMPLE Road', points: [] },
    };
  }

  return {
    source: 'sample',
    landmarks: [],
    road: { name: 'No road data found', points: [] },
  };
}
