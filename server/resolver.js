import { parseTranscript } from './parser.js';
import { brandOf, brandsAmong } from './brands.js';
import {
  isPrimaryEligible,
  isSupportingEligible,
  RELEVANCE_CLASSES,
} from './dataLoader.js';

const METERS_PER_DEG_LAT = 111320;

// ── Geometry helpers ─────────────────────────────────────────────────────────

function toLocalMeters(lat, lon, refLat, refLon) {
  const metersPerDegLon = METERS_PER_DEG_LAT * Math.cos((refLat * Math.PI) / 180);
  return {
    x: (lon - refLon) * metersPerDegLon,
    y: (lat - refLat) * METERS_PER_DEG_LAT,
  };
}

/**
 * Euclidean distance in meters between two lat/lon points.
 */
export function distanceMeters(a, b) {
  const refLat = (a.lat + b.lat) / 2;
  const p1 = toLocalMeters(a.lat, a.lon, refLat, a.lon);
  const p2 = toLocalMeters(b.lat, b.lon, refLat, a.lon);
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

/**
 * Projects all landmarks onto the ordered road polyline, computing:
 *   chainage       — cumulative arc-length meters from points[0]
 *   side           — 'left' | 'right' (cross-product of segment vs point)
 *   distanceToRoad — perpendicular distance in meters from road centreline
 *
 * Preserves all existing fields (including relevanceClass, role, dataSource etc.).
 */
export function projectLandmarksOntoRoad(landmarks, road) {
  const points = Array.isArray(road?.points) ? road.points : [];
  if (points.length < 2) {
    return {
      roadLength: 0,
      projected: landmarks.map((lm) => ({
        ...lm,
        chainage: 0,
        side: 'left',
        distanceToRoad: lm.distanceToRoad ?? 0,
      })),
    };
  }

  const refLat = points[0][0];
  const refLon = points[0][1];
  const localPts = points.map(([lat, lon]) => toLocalMeters(lat, lon, refLat, refLon));

  const cumDist = [0];
  for (let i = 1; i < localPts.length; i += 1) {
    cumDist.push(cumDist[i - 1] + Math.hypot(
      localPts[i].x - localPts[i - 1].x,
      localPts[i].y - localPts[i - 1].y
    ));
  }
  const roadLength = cumDist[cumDist.length - 1];

  const projected = landmarks.map((lm) => {
    const p = toLocalMeters(lm.lat, lm.lon, refLat, refLon);
    let bestDist = Infinity;
    let bestChainage = 0;
    let bestSide = 'left';

    for (let i = 0; i < localPts.length - 1; i += 1) {
      const a = localPts[i];
      const b = localPts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;

      let t = 0;
      if (lenSq > 0) {
        t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
      }

      const projX = a.x + t * dx;
      const projY = a.y + t * dy;
      const dist = Math.hypot(p.x - projX, p.y - projY);

      if (dist < bestDist) {
        bestDist = dist;
        bestChainage = cumDist[i] + t * Math.sqrt(lenSq);
        const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
        bestSide = cross >= 0 ? 'left' : 'right';
      }
    }

    return {
      ...lm,
      chainage: Math.round(bestChainage),
      side: bestSide,
      distanceToRoad: Math.round(bestDist),
    };
  });

  return { roadLength, projected };
}

/**
 * Determines travel directions from parsed direction and clarification answers.
 */
export function resolveDirections(parsedDirection, answers = {}, labels = {}) {
  const dirInput = String(answers.direction || parsedDirection || '').toLowerCase();
  if (dirInput === 'forward' || (labels.endB && dirInput === labels.endB.toLowerCase())) {
    return ['forward'];
  }
  if (dirInput === 'reverse' || (labels.endA && dirInput === labels.endA.toLowerCase())) {
    return ['reverse'];
  }
  return ['forward', 'reverse'];
}

function getDirectionalMetrics(landmark, direction, roadLength) {
  if (direction === 'reverse') {
    return {
      chainage: Math.max(0, roadLength - landmark.chainage),
      side: landmark.side === 'left' ? 'right' : 'left',
    };
  }
  return { chainage: landmark.chainage, side: landmark.side };
}

/**
 * Builds ordinal lookup (1-based position by chainage in direction of travel) per type.
 * Counts only landmarks a driver actually passes on the road (roadside, roadside_extended,
 * custom). A "nearby" pump 400–800m off the road is not something a caller counts as
 * "the first pump", and counting it made e.g. "Bengaluru side first petrol pump" resolve
 * to an off-road, non-pinnable landmark. Contextual (>800m) landmarks are never counted.
 */
function buildOrdinalMap(corridorProjected, direction, roadLength) {
  const byType = new Map();
  for (const lm of corridorProjected) {
    if (!isPrimaryEligible(lm.relevanceClass)) continue;
    if (!byType.has(lm.type)) byType.set(lm.type, []);
    byType.get(lm.type).push(lm);
  }

  const ordinalById = new Map();
  for (const list of byType.values()) {
    const sorted = [...list].sort((a, b) => {
      return getDirectionalMetrics(a, direction, roadLength).chainage -
             getDirectionalMetrics(b, direction, roadLength).chainage;
    });
    sorted.forEach((lm, idx) => ordinalById.set(lm.id, idx + 1));
  }
  return ordinalById;
}

function mergeParsedWithAnswers(parsed, answers = {}, customLandmarks = []) {
  const base = {
    landmarks: Array.isArray(parsed?.landmarks) ? [...parsed.landmarks] : [],
    direction: parsed?.direction || null,
    soft: Array.isArray(parsed?.soft) ? [...parsed.soft] : [],
    urgent: Boolean(parsed?.urgent),
    betweenPairs: Array.isArray(parsed?.incidentContext?.betweenPairs)
      ? [...parsed.incidentContext.betweenPairs]
      : [],
  };

  if (typeof answers.extraText === 'string' && answers.extraText.trim()) {
    const extra = parseTranscript(answers.extraText, 'mixed', customLandmarks);
    base.landmarks.push(...extra.landmarks);
    if (!base.direction && extra.direction) base.direction = extra.direction;
    for (const s of extra.soft) {
      if (!base.soft.includes(s)) base.soft.push(s);
    }
    if (extra.urgent) base.urgent = true;
  }

  return base;
}

/**
 * Removes repeated clues ("bus stop bus stop") and sets aside clues whose category has
 * no corridor landmark. Between-pairs index into the clue list, so that mode is left intact.
 */
function partitionClues(clues, corridorProjected, betweenPairs = [], hasAnswerClues = false) {
  if (betweenPairs.length > 0) return { usableClues: clues, unresolvedReferences: [] };

  const deduped = [];
  for (const c of clues) {
    const dup = deduped.find(
      (d) =>
        d.type === c.type &&
        (d.ordinal ?? null) === (c.ordinal ?? null) &&
        (d.customName ?? null) === (c.customName ?? null) &&
        (d.relation === c.relation || d.relation == null || c.relation == null)
    );
    if (dup) {
      if (dup.relation == null && c.relation != null) dup.relation = c.relation;
    } else {
      deduped.push({ ...c });
    }
  }

  // Only set clues aside once the caller has added landmarks in answer to a clarification;
  // a first description like "near the temple, after the petrol pump" keeps its joint
  // meaning and stays insufficient evidence rather than pinning the petrol pump.
  if (!hasAnswerClues) return { usableClues: deduped, unresolvedReferences: [] };

  const corridorTypes = new Set(corridorProjected.map((lm) => lm.type));
  const isUsable = (c) => c.type === 'custom' || corridorTypes.has(c.type);
  const usable = deduped.filter(isUsable);
  // If nothing is usable, keep the clues so the caller still gets the insufficient-evidence path.
  if (usable.length === 0) return { usableClues: deduped, unresolvedReferences: [] };
  return { usableClues: usable, unresolvedReferences: deduped.filter((c) => !isUsable(c)) };
}

const CALLER_NAMED_POINTS = 3;

// Words that appear in many landmark names and so cannot identify one.
const COMMON_NAME_WORDS = new Set(`petrol pump bunk school college hospital clinic temple mandir church masjid mosque
bus stop stand station junction road nagar main cross circle government public high primary english medium
centre center multispeciality speciality terminus layout colony market complex limited private`.split(/\s+/));

/**
 * The caller named this landmark: in a clarification answer ("Which hospital: LIMS or Trident?"
 * → "LIMS") or in their first sentence ("GST road Tambaram bus stop" → Tambaram MTC Terminus).
 * A distinctive word of the name is enough, but never the road's own name or direction words.
 */
function callerNamedLandmark(candidate, answers = {}, transcript = '', roadWords = new Set()) {
  const said = `${answers.extraText || ''} ${transcript || ''}`.toLowerCase();
  const name = String(candidate.name || '').trim().toLowerCase();
  if (!said.trim() || !name || /^unnamed/.test(name) || name.length < 3) return false;
  if (said.includes(name)) return true;
  const saidWords = new Set(said.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  return name.split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 5 && !COMMON_NAME_WORDS.has(w) && !roadWords.has(w))
    .some((w) => saidWords.has(w));
}

function matchesClueType(candidate, clue) {
  if (clue.type === 'custom') {
    if (candidate.type !== 'custom') return false;
    const targetName = (clue.customName || clue.ref || '').toLowerCase();
    return targetName
      ? candidate.name.toLowerCase().includes(targetName) ||
        targetName.includes(candidate.name.toLowerCase())
      : true;
  }
  return candidate.type === clue.type;
}

function countSoftTieScore(candidate, softClues) {
  if (!softClues?.length) return 0;
  const hay = (candidate.name || '').toLowerCase();
  return softClues.filter((c) => hay.includes(c.toLowerCase())).length;
}

// ── Relation scoring ─────────────────────────────────────────────────────────
//
// Each relation is scored between an anchor and a candidate.
// The relation describes where the caller is relative to the anchor landmark;
// it NEVER fabricates new coordinates across the road or beyond the dataset.

const NEAR_DIST_M = 500;
const AFTER_MAX_M = 2000;
const OPPOSITE_MAX_M = 200;
const BETWEEN_MAX_GAP_M = 3000;

function scoreRelationPair({
  anchor,
  candidate,
  anchorClue,
  anchorMetrics,
  candMetrics,
  anchorOrd,
}) {
  const dist = distanceMeters(candidate, anchor);
  const deltaChainage = candMetrics.chainage - anchorMetrics.chainage;

  let pairScore = 0;
  const pairLabels = [];
  let relationMatched = false;

  const relation = anchorClue.relation;

  if (relation === 'after') {
    if (deltaChainage > 0 && deltaChainage <= AFTER_MAX_M) {
      relationMatched = true;
      pairLabels.push(`after ${anchor.name} (+${Math.round(deltaChainage)}m along road)`);
    }
  } else if (relation === 'before') {
    if (deltaChainage < 0 && Math.abs(deltaChainage) <= AFTER_MAX_M) {
      relationMatched = true;
      pairLabels.push(`before ${anchor.name} (${Math.round(Math.abs(deltaChainage))}m before)`);
    }
  } else if (relation === 'opposite') {
    if (anchorMetrics.side !== candMetrics.side && dist <= OPPOSITE_MAX_M) {
      relationMatched = true;
      pairLabels.push(`opposite ${anchor.name} (${Math.round(dist)}m across centreline)`);
    }
  } else {
    // 'near', 'behind', 'at', or null
    if (dist <= NEAR_DIST_M) {
      relationMatched = true;
      const relWord = relation === 'behind' ? 'behind' : 'near';
      pairLabels.push(`${relWord} ${anchor.name} (${Math.round(dist)}m)`);
    }
  }

  if (relationMatched) {
    pairScore += 2;
    if (anchorClue.type === 'custom') {
      pairScore += 3;
      pairLabels.push(`saved pin: ${anchor.name}`);
    } else if (anchorClue.ordinal != null && anchorOrd === anchorClue.ordinal) {
      pairScore += 3;
      pairLabels.push(`ordinal #${anchorClue.ordinal} ${anchorClue.type}`);
    }
  }

  return { pairScore, pairLabels, relationMatched };
}

/**
 * Selects which clue(s) represent the primary target vs supporting anchors.
 * Distinguishes:
 *   - "Second petrol pump towards Hyderabad, near a school" -> target: petrol_pump #2, anchor: school (near)
 *   - "petrol pump ke baad school" -> target: school, anchor: petrol_pump (after)
 *   - "Near the temple, after the petrol pump" -> all clues are relative references (strict joint mode)
 *   - "Between the hospital and petrol pump" -> between-bounds mode
 */
function classifyClueRoles(clues, betweenPairs = []) {
  if (clues.length <= 1) {
    return {
      mode: 'single',
      targetClue: clues[0] || null,
      anchorClues: [],
      betweenClues: [],
    };
  }

  if (betweenPairs.length > 0 || clues.every((c) => c.relation === 'between')) {
    const pair = betweenPairs[0] || [0, 1];
    return {
      mode: 'between',
      targetClue: null,
      anchorClues: clues.filter((_, idx) => idx !== pair[0] && idx !== pair[1]),
      betweenClues: [clues[pair[0]], clues[pair[1]]].filter(Boolean),
    };
  }

  const directClues = clues
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => c.relation === null || c.relation === 'at');

  if (directClues.length === 1) {
    const targetIdx = directClues[0].idx;
    return {
      mode: 'target_with_anchors',
      targetClue: clues[targetIdx],
      anchorClues: clues.filter((_, idx) => idx !== targetIdx),
      betweenClues: [],
    };
  }

  if (directClues.length > 1) {
    // Prefer an ordinal or custom clue as primary target, else last direct clue
    const preferred =
      directClues.find(({ c }) => c.ordinal != null || c.type === 'custom') ||
      directClues[directClues.length - 1];
    return {
      mode: 'target_with_anchors',
      targetClue: clues[preferred.idx],
      anchorClues: clues.filter((_, idx) => idx !== preferred.idx),
      betweenClues: [],
    };
  }

  // All clues carry relative prepositions (e.g., "Near the temple, after the petrol pump").
  // Do NOT treat an 'after'/'before'/'opposite' anchor as the incident's own pin unless
  // actual geographic evidence supports the joint relationship.
  return {
    mode: 'all_relative',
    targetClue: null,
    anchorClues: clues,
    betweenClues: [],
  };
}

/**
 * Builds a human-readable locationContext note explaining how the caller described
 * their position relative to this candidate landmark.
 */
function buildLocationContext(candidate, targetClue, matchedClues, supportingRefs = []) {
  const relation = targetClue?.relation ?? null;
  const isRelativeReference =
    relation === 'after' ||
    relation === 'before' ||
    relation === 'opposite' ||
    relation === 'behind' ||
    relation === 'between';

  const notesByRelation = {
    at:       `Caller reported being at ${candidate.name}. Landmark reference used — confirm exact spot.`,
    near:     `Caller is near ${candidate.name}. Landmark used as reference — incident may be in the immediate vicinity.`,
    behind:   `Caller said behind ${candidate.name}. Exact position relative to landmark is unknown — treat as general vicinity.`,
    opposite: `Caller is opposite ${candidate.name} (centreline side comparison only — verify carriageway with caller).`,
    after:    `Caller was past ${candidate.name} along the road. Incident is ahead of this landmark — do not treat landmark itself as exact spot.`,
    before:   `Caller had not yet reached ${candidate.name}. Incident is before this landmark along the road.`,
    between:  `Candidate lies along corridor between ${supportingRefs.map((r) => r.name).join(' and ')} — verify exact position.`,
  };

  return {
    relation,
    isRelativeReference,
    note: notesByRelation[relation] ?? `Landmark reference: ${candidate.name} (not necessarily exact incident spot).`,
    matchedClues,
  };
}

/**
 * Scores a primary-eligible candidate against parsed clues under one direction.
 * Supporting (`nearby`) landmarks in `corridorProjected` act as anchors only.
 */
function scoreCandidateInDirection({
  candidate,
  corridorProjected,
  ordinalById,
  clues,
  betweenPairs,
  direction,
  roadLength,
  answers,
  phoneLocation,
  softClues,
  explicitDirectionSpecified,
  extendedPolicy,
}) {
  const candMetrics = getDirectionalMetrics(candidate, direction, roadLength);
  let score = 0;
  const matchedClues = [];
  const evidenceBreakdown = [];
  const supportingReferences = [];

  if (clues.length === 0) {
    return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
  }

  const roles = classifyClueRoles(clues, betweenPairs);
  let hasOrdinalMatch = false;
  let hasAnchorMatch = false;
  let hasGpsMatch = false;
  let hasNearbyAnswer = false;
  const softMatchCount = countSoftTieScore(candidate, softClues);

  if (roles.mode === 'between' && roles.betweenClues.length === 2) {
    const [clueA, clueB] = roles.betweenClues;
    const poolA = corridorProjected.filter((lm) => matchesClueType(lm, clueA) && lm.id !== candidate.id);
    const poolB = corridorProjected.filter((lm) => matchesClueType(lm, clueB) && lm.id !== candidate.id);

    let bestPair = null;
    for (const a of poolA) {
      const mA = getDirectionalMetrics(a, direction, roadLength);
      if (clueA.ordinal != null && ordinalById.get(a.id) !== clueA.ordinal) continue;
      for (const b of poolB) {
        if (a.id === b.id) continue;
        if (clueB.ordinal != null && ordinalById.get(b.id) !== clueB.ordinal) continue;
        const mB = getDirectionalMetrics(b, direction, roadLength);
        const minC = Math.min(mA.chainage, mB.chainage);
        const maxC = Math.max(mA.chainage, mB.chainage);
        const span = maxC - minC;
        if (span > 0 && span <= BETWEEN_MAX_GAP_M && candMetrics.chainage > minC && candMetrics.chainage < maxC) {
          if (!bestPair || span < bestPair.span) {
            bestPair = { a, b, span };
          }
        }
      }
    }

    if (!bestPair) {
      return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
    }

    score += 3;
    hasAnchorMatch = true;
    matchedClues.push(`between ${bestPair.a.name} and ${bestPair.b.name} (${Math.round(bestPair.span)}m span)`);
    evidenceBreakdown.push({
      factor: 'between_relation',
      points: 3,
      detail: `Along corridor between ${bestPair.a.name} and ${bestPair.b.name}`,
    });
    supportingReferences.push(
      { id: bestPair.a.id, name: bestPair.a.name, type: bestPair.a.type, relevanceClass: bestPair.a.relevanceClass },
      { id: bestPair.b.id, name: bestPair.b.name, type: bestPair.b.type, relevanceClass: bestPair.b.relevanceClass }
    );
  } else if (roles.mode === 'all_relative') {
    // Caller gave only relative clues (e.g. "Near the temple, after the petrol pump").
    // Require a primary candidate that either IS a 'near'/'behind' landmark (not 'after'/'before'/'opposite' alone)
    // OR is within NEAR_DIST_M of one, AND satisfies every other relative constraint!
    const nearLikeClues = clues.filter((c) => c.relation === 'near' || c.relation === 'behind');
    const positionalClues = clues.filter((c) => c.relation !== 'near' && c.relation !== 'behind');

    if (nearLikeClues.length === 0) {
      // e.g. only "after X" — treat single clue via standard single-clue path if 1 clue;
      // if multiple positional-only clues, candidate cannot satisfy without a target.
      return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
    }

    const primaryNearClue = nearLikeClues[0];
    if (!matchesClueType(candidate, primaryNearClue)) {
      return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
    }

    if (primaryNearClue.ordinal != null) {
      if (ordinalById.get(candidate.id) !== primaryNearClue.ordinal) {
        return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
      }
      hasOrdinalMatch = true;
      score += 3;
      matchedClues.push(`ordinal #${primaryNearClue.ordinal} ${primaryNearClue.type} (${direction})`);
      evidenceBreakdown.push({ factor: 'ordinal', points: 3, detail: `#${primaryNearClue.ordinal} ${primaryNearClue.type}` });
    }

    score += 2;
    matchedClues.push(`${primaryNearClue.relation} ${primaryNearClue.type}`);
    evidenceBreakdown.push({ factor: 'category', points: 2, detail: candidate.type });

    const remainingClues = [...nearLikeClues.slice(1), ...positionalClues];
    for (const anchorClue of remainingClues) {
      let bestAnchorBonus = 0;
      let bestAnchorLabels = null;
      let bestAnchorObj = null;

      for (const anchor of corridorProjected) {
        if (!matchesClueType(anchor, anchorClue) || anchor.id === candidate.id) continue;
        const anchorMetrics = getDirectionalMetrics(anchor, direction, roadLength);
        const anchorOrd = ordinalById.get(anchor.id);
        const { pairScore, pairLabels } = scoreRelationPair({
          anchor,
          candidate,
          anchorClue,
          anchorMetrics,
          candMetrics,
          anchorOrd,
        });
        if (pairScore > bestAnchorBonus) {
          bestAnchorBonus = pairScore;
          bestAnchorLabels = pairLabels;
          bestAnchorObj = anchor;
        }
      }

      if (bestAnchorBonus === 0) {
        // Joint relative description NOT geographically supported on this corridor
        return { score: 0, matchedClues: [], evidenceBreakdown: [], supportingReferences: [], targetClue: null };
      }
      hasAnchorMatch = true;
      score += bestAnchorBonus;
      matchedClues.push(...bestAnchorLabels);
      evidenceBreakdown.push({ factor: 'anchor_relation', points: bestAnchorBonus, detail: bestAnchorLabels.join(', ') });
      if (bestAnchorObj) {
        supportingReferences.push({
          id: bestAnchorObj.id,
          name: bestAnchorObj.name,
          type: bestAnchorObj.type,
          relevanceClass: bestAnchorObj.relevanceClass,
          relation: anchorClue.relation,
        });
      }
    }
  } else {
    // Single clue OR targetClue + anchorClues
    const targetClue = roles.targetClue;
    const anchorClues = roles.anchorClues;

    if (!targetClue || !matchesClueType(candidate, targetClue)) {
      return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue: null };
    }

    if (targetClue.type === 'custom') {
      score += 3;
      matchedClues.push(`saved pin: ${candidate.name}`);
      evidenceBreakdown.push({ factor: 'custom_pin', points: 3, detail: candidate.name });
    }

    const candOrd = ordinalById.get(candidate.id);
    if (targetClue.ordinal != null) {
      if (candOrd === targetClue.ordinal) {
        hasOrdinalMatch = true;
        score += 3;
        matchedClues.push(`ordinal #${targetClue.ordinal} ${targetClue.type} (${direction})`);
        evidenceBreakdown.push({ factor: 'ordinal', points: 3, detail: `#${targetClue.ordinal} ${targetClue.type}` });
      } else {
        return { score: 0, matchedClues, evidenceBreakdown, supportingReferences, targetClue };
      }
    }

    const relLabel = targetClue.relation
      ? `${targetClue.relation} ${targetClue.type}`
      : `target ${targetClue.type}`;
    score += 2;
    matchedClues.push(relLabel);
    evidenceBreakdown.push({ factor: 'category', points: 2, detail: relLabel });

    for (const anchorClue of anchorClues) {
      let bestAnchorBonus = 0;
      let bestAnchorLabels = null;
      let bestAnchorObj = null;

      for (const anchor of corridorProjected) {
        if (!matchesClueType(anchor, anchorClue) || anchor.id === candidate.id) continue;
        const anchorMetrics = getDirectionalMetrics(anchor, direction, roadLength);
        const anchorOrd = ordinalById.get(anchor.id);

        const { pairScore, pairLabels } = scoreRelationPair({
          anchor,
          candidate,
          anchorClue,
          anchorMetrics,
          candMetrics,
          anchorOrd,
        });

        if (pairScore > bestAnchorBonus) {
          bestAnchorBonus = pairScore;
          bestAnchorLabels = pairLabels;
          bestAnchorObj = anchor;
        }
      }

      if (bestAnchorBonus > 0 && bestAnchorLabels) {
        hasAnchorMatch = true;
        score += bestAnchorBonus;
        matchedClues.push(...bestAnchorLabels);
        evidenceBreakdown.push({
          factor: 'anchor_relation',
          points: bestAnchorBonus,
          detail: bestAnchorLabels.join(', '),
        });
        if (bestAnchorObj) {
          supportingReferences.push({
            id: bestAnchorObj.id,
            name: bestAnchorObj.name,
            type: bestAnchorObj.type,
            relevanceClass: bestAnchorObj.relevanceClass,
            relation: anchorClue.relation,
          });
        }
      }
    }
  }

  // Direction of travel bonus (only when caller/answer explicitly gave a direction — avoids double-counting).
  if (explicitDirectionSpecified) {
    score += 1;
    matchedClues.push(`direction: ${direction}`);
    evidenceBreakdown.push({ factor: 'direction', points: 1, detail: direction });
  }

  // Clarification answer: nearby landmark within 300m (corridorProjected only, never contextual).
  if (answers?.nearbyType && answers.nearbyType !== 'neither' && answers.nearbyType !== 'none') {
    const nearbyMatch = corridorProjected.find(
      (other) =>
        other.id !== candidate.id &&
        other.type === answers.nearbyType &&
        distanceMeters(candidate, other) <= 300
    );
    if (nearbyMatch) {
      hasNearbyAnswer = true;
      score += 2;
      matchedClues.push(`nearby ${answers.nearbyType}: ${nearbyMatch.name}`);
      evidenceBreakdown.push({ factor: 'clarification_nearby', points: 2, detail: nearbyMatch.name });
      supportingReferences.push({
        id: nearbyMatch.id,
        name: nearbyMatch.name,
        type: nearbyMatch.type,
        relevanceClass: nearbyMatch.relevanceClass,
        relation: 'near',
      });
    }
  }

  // Simulated GPS proximity bonus.
  if (score > 0 && phoneLocation?.lat != null && phoneLocation?.lon != null) {
    const gpsDist = distanceMeters(candidate, phoneLocation);
    let gpsPts = 0;
    if (gpsDist <= 500) gpsPts = 3;
    else if (gpsDist <= 1500) gpsPts = 2;
    else if (gpsDist <= 3000) gpsPts = 1;
    if (gpsPts > 0) {
      hasGpsMatch = true;
      score += gpsPts;
      matchedClues.push(`near simulated GPS (${Math.round(gpsDist)}m)`);
      evidenceBreakdown.push({ factor: 'simulated_gps', points: gpsPts, detail: `${Math.round(gpsDist)}m` });
    }
  }

  // Soft clue tie-breaker / corroboration (only when matched in candidate name).
  if (softMatchCount > 0) {
    const softPts = Math.min(1, softMatchCount * 0.5);
    score += softPts;
    evidenceBreakdown.push({ factor: 'soft_clue', points: softPts, detail: `${softMatchCount} soft clue match` });
  }

  // Relevance class & explicit roadside_extended eligibility gating.
  if (candidate.relevanceClass === RELEVANCE_CLASSES.ROADSIDE_EXTENDED) {
    if (extendedPolicy === 'never') {
      return { score: 0, matchedClues: [], evidenceBreakdown: [], supportingReferences: [], targetClue: roles.targetClue };
    }
    const corroborated =
      hasOrdinalMatch ||
      explicitDirectionSpecified ||
      hasAnchorMatch ||
      hasGpsMatch ||
      hasNearbyAnswer ||
      softMatchCount > 0 ||
      candidate.type === 'custom';
    if (extendedPolicy === 'corroborated' && !corroborated) {
      // Do not automatically admit roadside_extended merely for being <=400m without corroborating evidence.
      return { score: 0, matchedClues: [], evidenceBreakdown: [], supportingReferences: [], targetClue: roles.targetClue };
    }
  } else if (candidate.relevanceClass === RELEVANCE_CLASSES.ROADSIDE) {
    // Small geographic relevance preference for roadside (0-150m) over extended (>150-400m).
    score += 0.5;
    evidenceBreakdown.push({ factor: 'relevance_class', points: 0.5, detail: `roadside (${candidate.distanceToRoad}m)` });
  }

  return {
    score: Number(score.toFixed(2)),
    matchedClues,
    evidenceBreakdown,
    supportingReferences,
    targetClue: roles.targetClue,
  };
}

function relevanceUncertaintyAdd(relevanceClass, targetClue) {
  let add = 0;
  if (relevanceClass === RELEVANCE_CLASSES.ROADSIDE_EXTENDED) add += 150;
  if (
    targetClue?.relation === 'after' ||
    targetClue?.relation === 'before' ||
    targetClue?.relation === 'opposite'
  ) {
    add += 100;
  }
  return add;
}

function buildUncertaintyNote(candidate, targetClue) {
  const parts = [];
  if (candidate.relevanceClass === RELEVANCE_CLASSES.ROADSIDE_EXTENDED) {
    parts.push(`Extended roadside (${candidate.distanceToRoad}m from road centreline — verify access)`);
  } else if (candidate.distanceToRoad != null) {
    parts.push(`Roadside (${candidate.distanceToRoad}m from centreline)`);
  }
  if (targetClue?.relation && targetClue.relation !== 'at') {
    parts.push(`caller stated "${targetClue.relation}" relative to landmark`);
  }
  return parts.join('; ') || 'Landmark reference point';
}

// ── Main resolver ─────────────────────────────────────────────────────────────

/**
 * Resolves a parsed landmark description against the loaded dataset.
 *
 * Key design points:
 *   - Only PRIMARY-ELIGIBLE landmarks (roadside, corroborated roadside_extended, custom) become candidates.
 *   - NEARBY landmarks participate as supporting anchors and in clarification checks, NEVER primary pins.
 *   - CONTEXTUAL landmarks (>800m) are kept for clarification context only; NEVER primary or spatial anchors.
 *   - Ordinal counting uses corridor-eligible landmarks (primary + nearby) only.
 *   - Returns `insufficientEvidence: true` with retained supporting/contextual references when no
 *     eligible primary candidate matches.
 */
export function resolveLocation({
  parsed,
  dataset,
  answers = {},
  phoneLocation = null,
  customLandmarks = [],
  extendedPolicy = process.env.THIKANA_EXTENDED_POLICY || 'corroborated',
}) {
  const allCustom = [
    ...(Array.isArray(dataset?.customLandmarks) ? dataset.customLandmarks : []),
    ...(Array.isArray(customLandmarks) ? customLandmarks : []),
  ];
  const effectiveParsed = mergeParsedWithAnswers(parsed, answers, allCustom);
  const allLandmarks = [
    ...(Array.isArray(dataset?.landmarks) ? dataset.landmarks : []),
    ...allCustom,
  ];
  const road = dataset?.road || { points: [] };

  const { roadLength, projected: allProjected } = projectLandmarksOntoRoad(allLandmarks, road);

  // Separate contextual (>800m) from corridor landmarks so contextual never affects
  // primary candidates, ordinals, or spatial scoring.
  const contextualLandmarks = allProjected.filter(
    (lm) => lm.relevanceClass === RELEVANCE_CLASSES.CONTEXTUAL
  );
  const corridorProjected = allProjected.filter(
    (lm) => isSupportingEligible(lm.relevanceClass)
  );
  const primaryPool = corridorProjected.filter(
    (lm) => isPrimaryEligible(lm.relevanceClass)
  );

  // A clue whose category has NO corridor (≤800m) landmark can never be a target or a
  // spatial anchor (contextual landmarks must not contribute spatial scoring). Keeping it
  // in joint scoring would block every later clue the caller adds in answer to a
  // clarification, so it is set aside as an unresolved reference instead.
  const originalClueCount = Array.isArray(parsed?.landmarks) ? parsed.landmarks.length : 0;
  const { usableClues, unresolvedReferences } = partitionClues(
    effectiveParsed.landmarks,
    corridorProjected,
    effectiveParsed.betweenPairs,
    effectiveParsed.landmarks.length > originalClueCount
  );
  effectiveParsed.landmarks = usableClues;

  const directions = resolveDirections(effectiveParsed.direction, answers, dataset?.road || {});
  const explicitDirectionSpecified = directions.length === 1;
  const rawHypotheses = [];
  const transcript = parsed?.incidentContext?.originalTranscript || '';
  const roadWords = new Set(
    [dataset?.road?.name, dataset?.road?.endA, dataset?.road?.endB, dataset?.name, ...(dataset?.aliases || [])]
      .join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  );

  for (const direction of directions) {
    const ordinalById = buildOrdinalMap(corridorProjected, direction, roadLength);

    for (const candidate of primaryPool) {
      const res = scoreCandidateInDirection({
        candidate,
        corridorProjected,
        ordinalById,
        clues: effectiveParsed.landmarks,
        betweenPairs: effectiveParsed.betweenPairs,
        direction,
        roadLength,
        answers,
        phoneLocation,
        softClues: effectiveParsed.soft,
        explicitDirectionSpecified,
        extendedPolicy,
      });

      if (res.score > 0) {
        // The caller named this exact landmark in a clarification answer ("Which hospital —
        // LIMS or Trident?" → "LIMS"). Only real names count; "Unnamed ..." never matches.
        // The caller read the company sign ("Which company is the petrol pump?" → "HP"):
        // keep pumps of that brand (and unbranded ones), drop the other brands.
        const wantBrand = answers.pumpBrand ? brandOf(answers.pumpBrand) : null;
        if (wantBrand && candidate.type === 'petrol_pump') {
          const has = brandOf(candidate.name);
          if (has && has !== wantBrand) continue;
          if (has === wantBrand) {
            res.score += CALLER_NAMED_POINTS;
            res.matchedClues = [...res.matchedClues, `caller saw the ${wantBrand} sign`];
            res.evidenceBreakdown = [...res.evidenceBreakdown, { factor: 'pump_brand', points: CALLER_NAMED_POINTS, detail: wantBrand }];
          }
        }
        const namedByCaller = callerNamedLandmark(candidate, answers, transcript, roadWords);
        if (namedByCaller) {
          res.score += CALLER_NAMED_POINTS;
          res.matchedClues = [...res.matchedClues, `caller named "${candidate.name}"`];
          res.evidenceBreakdown = [
            ...res.evidenceBreakdown,
            { factor: 'caller_named', points: CALLER_NAMED_POINTS, detail: candidate.name },
          ];
        }
        const metrics = getDirectionalMetrics(candidate, direction, roadLength);
        rawHypotheses.push({
          id: candidate.id,
          name: candidate.name,
          type: candidate.type,
          lat: candidate.lat,
          lon: candidate.lon,
          dataSource: candidate.dataSource,
          relevanceClass: candidate.relevanceClass,
          role: candidate.role,
          distanceToRoad: candidate.distanceToRoad,
          direction,
          chainage: Math.round(metrics.chainage),
          side: metrics.side,
          score: res.score,
          softTieScore: countSoftTieScore(candidate, effectiveParsed.soft),
          matchedClues: res.matchedClues,
          evidenceBreakdown: res.evidenceBreakdown,
          supportingReferences: res.supportingReferences,
          targetClue: res.targetClue,
        });
      }
    }
  }

  // Sort: score desc, soft-tie desc, distance-to-road asc (closer = better).
  rawHypotheses.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.softTieScore !== a.softTieScore) return b.softTieScore - a.softTieScore;
    return a.distanceToRoad - b.distanceToRoad;
  });

  // Deduplicate by landmark id (keep best-direction entry).
  const uniqueById = [];
  const seenIds = new Set();
  for (const item of rawHypotheses) {
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id);
      uniqueById.push(item);
    }
  }

  const insufficientEvidence = uniqueById.length === 0;

  // Gather supporting corridor references and contextual references for insufficient-evidence or dispatcher display.
  const mentionedTypes = new Set(effectiveParsed.landmarks.map((l) => l.type));
  const supportingReferences = corridorProjected
    .filter((lm) => lm.relevanceClass === RELEVANCE_CLASSES.NEARBY && mentionedTypes.has(lm.type))
    .map((lm) => ({
      id: lm.id,
      name: lm.name,
      type: lm.type,
      distanceToRoad: lm.distanceToRoad,
      relevanceClass: lm.relevanceClass,
      role: lm.role,
      dataSource: lm.dataSource,
    }));

  const contextualReferences = contextualLandmarks
    .filter((lm) => mentionedTypes.has(lm.type))
    .map((lm) => ({
      id: lm.id,
      name: lm.name,
      type: lm.type,
      distanceToRoad: lm.distanceToRoad,
      relevanceClass: lm.relevanceClass,
      role: lm.role,
    }));

  let insufficientReason = null;
  if (insufficientEvidence) {
    if (effectiveParsed.landmarks.length === 0) {
      insufficientReason = 'No recognizable landmark clues found in caller description.';
    } else if (supportingReferences.length > 0) {
      insufficientReason =
        'Only supporting (>400–800m) landmarks matched — they cannot be used as a primary incident pin without a roadside landmark.';
    } else if (contextualReferences.length > 0) {
      insufficientReason =
        'Mentioned landmark category only appears >800m off the corridor (contextual only) — insufficient evidence for a roadside pin.';
    } else {
      insufficientReason = 'No eligible roadside landmark matched the described clues or relationship.';
    }
  }

  // Brands among the plausible pumps (top 12): lets the clarifier ask "which company?".
  const pumpBrands = brandsAmong(uniqueById.slice(0, 12).filter((c) => c.type === 'petrol_pump'));

  const top3 = uniqueById.slice(0, 3);
  const totalTopScore = top3.reduce((sum, item) => sum + item.score, 0);

  const candidates = top3.map((item) => {
    const rawShare = totalTopScore > 0 ? item.score / totalTopScore : 0;
    const matchScore = Number(Math.min(0.95, rawShare).toFixed(3));
    const radiusMeters =
      Math.round(150 + (1 - matchScore) * 1500) +
      relevanceUncertaintyAdd(item.relevanceClass, item.targetClue);

    return {
      id: item.id,
      name: item.name,
      type: item.type,
      lat: item.lat,
      lon: item.lon,
      dataSource: item.dataSource,
      relevanceClass: item.relevanceClass,
      role: item.role,
      distanceToRoad: item.distanceToRoad,
      direction: item.direction,
      chainage: item.chainage,
      side: item.side,
      score: item.score,
      confidence: matchScore, // retained for API/test backward compatibility; represents matchScore, not probability
      matchScore,
      radiusMeters,
      uncertainty: buildUncertaintyNote(item, item.targetClue),
      matchedClues: item.matchedClues,
      evidenceBreakdown: item.evidenceBreakdown,
      supportingReferences: item.supportingReferences,
      locationContext: buildLocationContext(
        item,
        item.targetClue,
        item.matchedClues,
        item.supportingReferences
      ),
    };
  });

  return {
    candidates,
    projectedLandmarks: corridorProjected,
    contextualLandmarks,
    supportingReferences,
    contextualReferences,
    unresolvedReferences,
    roadLength: Math.round(roadLength),
    directionsEvaluated: directions,
    insufficientEvidence,
    insufficientReason,
    pumpBrands,
  };
}
