import { isPrimaryEligible, RELEVANCE_CLASSES } from './dataLoader.js';
import { distanceMeters, resolveDirections } from './resolver.js';
import { brandOf } from './brands.js';

const CONFIDENCE_GAP_THRESHOLD = 0.15;
const MAX_EXTRA_LANDMARK_ASKS = 1;

/**
 * Checks whether asking about a nearby landmark type would split the top two candidates.
 * Returns 1 if exactly one of the two has a corridor-eligible landmark of that type within 300m.
 */
function nearbySplitScore(candA, candB, corridorLandmarks, type) {
  const hasA = corridorLandmarks.some(
    (lm) => lm.id !== candA.id && lm.type === type && distanceMeters(candA, lm) <= 300
  );
  const hasB = corridorLandmarks.some(
    (lm) => lm.id !== candB.id && lm.type === type && distanceMeters(candB, lm) <= 300
  );
  return hasA !== hasB ? 1 : 0;
}

/**
 * Returns distinct types present in corridorLandmarks (never contextual).
 */
function presentTypes(corridorLandmarks) {
  const types = new Set();
  for (const lm of corridorLandmarks) {
    if (lm.type && lm.type !== 'custom') types.add(lm.type);
  }
  return types;
}

function formatCategoryList(types) {
  const arr = [...types].slice(0, 4).map((t) => t.replace('_', ' '));
  if (arr.length === 0) return 'landmark';
  if (arr.length === 1) return `a ${arr[0]}`;
  return `a ${arr.slice(0, -1).join(', ')}, or ${arr[arr.length - 1]}`;
}

/**
 * Builds a specific-name question when top two candidates have the same type AND distinct, real names.
 * Avoids uselessly asking between two "Unnamed ..." entries.
 */
function buildSpecificLandmarkQuestion(candidates) {
  if (candidates.length < 2) return null;
  if (candidates[0].type !== candidates[1].type) return null;
  const n0 = String(candidates[0].name || '').trim();
  const n1 = String(candidates[1].name || '').trim();
  if (!n0 || !n1 || n0 === n1) return null;
  if (/^unnamed\b/i.test(n0) || /^unnamed\b/i.test(n1)) return null;
  // "HP or Hindustan Petroleum?" is one company under two names: not a real choice.
  if (candidates[0].type === 'petrol_pump' && brandOf(n0) && brandOf(n0) === brandOf(n1)) return null;

  const type = candidates[0].type.replace('_', ' ');
  return {
    needed: true,
    id: 'specific_landmark',
    field: 'extraText',
    question: `Which ${type} — ${n0} or ${n1}?`,
    options: [n0, n1],
  };
}

/**
 * Chooses the most useful, non-repetitive clarification question when evidence is insufficient
 * or candidates cannot yet be distinguished.
 *
 * Rules:
 *   - Never ask about a category absent from corridorLandmarks.
 *   - Contextual (>800m) landmarks inform explanation text only, never spatial split checks.
 *   - Retain clarificationHistory / answers so already-answered questions are not repeated.
 *   - Do not claim certainty merely because 1 candidate remains if it is ineligible.
 */
export function chooseClarification({
  parsed,
  candidates = [],
  projectedLandmarks = [],
  contextualLandmarks = [],
  answers = {},
  clarificationHistory = [],
  labels = {},
  insufficientEvidence = false,
  pumpBrands = [],
}) {
  const corridorLandmarks = projectedLandmarks.filter(
    (lm) => lm.relevanceClass !== RELEVANCE_CLASSES.CONTEXTUAL
  );
  const availableTypes = presentTypes(corridorLandmarks);
  const askedIds = new Set([
    ...(Array.isArray(answers?.askedIds) ? answers.askedIds : []),
    ...clarificationHistory.map((h) => h?.questionId).filter(Boolean),
  ]);

  // Stop asking for "another landmark" after it has failed twice: repeating the same
  // open question does not help the caller, so hand the call to the dispatcher instead.
  const extraAsks = clarificationHistory.filter((h) => h?.questionId === 'extra_landmark').length;
  const extraExhausted = extraAsks >= MAX_EXTRA_LANDMARK_ASKS;
  const exhaustedResult = {
    needed: false,
    exhausted: true,
    question: null,
    message:
      'Clarification exhausted: the caller\'s answers did not narrow the location. Dispatcher review needed.',
  };

  // 0. Insufficient evidence or no eligible candidates.
  if (candidates.length === 0 || insufficientEvidence) {
    if (extraExhausted) return exhaustedResult;
    const mentionedType = parsed?.landmarks?.[0]?.type;
    const onlyContextual =
      mentionedType &&
      !availableTypes.has(mentionedType) &&
      contextualLandmarks.some((lm) => lm.type === mentionedType);

    const availablePhrase = formatCategoryList(availableTypes);
    let question;
    if (onlyContextual) {
      question = `No ${mentionedType.replace('_', ' ')} is directly on this highway corridor (mapped ones are >800m off-road). Can you name ${availablePhrase} right on the road?`;
    } else if (mentionedType && availableTypes.has(mentionedType)) {
      question = `I could not narrow down that ${mentionedType.replace('_', ' ')}. Can you share your travel direction or ${availablePhrase} nearby?`;
    } else {
      question = `I could not locate a matching roadside landmark. Can you name ${availablePhrase} on the road?`;
    }

    return {
      needed: true,
      id: 'extra_landmark',
      field: 'extraText',
      question,
      options: [],
    };
  }

  // 1. Single candidate: verify eligibility before accepting certainty.
  if (candidates.length === 1) {
    const only = candidates[0];
    if (!isPrimaryEligible(only.relevanceClass)) {
      return {
        needed: true,
        id: 'extra_landmark',
        field: 'extraText',
        question: `That landmark is off the main road. Can you name ${formatCategoryList(availableTypes)} on the highway?`,
        options: [],
      };
    }
    return { needed: false, question: null };
  }

  const evaluatedDirs = resolveDirections(parsed?.direction, answers, labels);

  // An ordinal ("2nd pump") counted from an unknown end is inherently ambiguous: when the
  // top two candidates come from opposite direction interpretations, a score gap between
  // them is not evidence for either end, so the gap shortcut must not skip the direction question.
  const ordinalDirectionAmbiguous =
    evaluatedDirs.length > 1 &&
    (parsed?.landmarks || []).some((lm) => Number.isInteger(lm?.ordinal)) &&
    candidates[0].direction &&
    candidates[1].direction &&
    candidates[0].direction !== candidates[1].direction;

  const gap = candidates[0].confidence - candidates[1].confidence;
  if (
    !ordinalDirectionAmbiguous &&
    gap >= CONFIDENCE_GAP_THRESHOLD &&
    candidates[0].confidence >= 0.4
  ) {
    return { needed: false, question: null };
  }

  // 2. Direction still ambiguous — ask first (most discriminating on a linear corridor).
  if (evaluatedDirs.length > 1 && !answers.direction && !askedIds.has('direction')) {
    return {
      needed: true,
      id: 'direction',
      field: 'direction',
      question: `Which direction are you travelling — towards ${labels.endB || 'one end'} or ${labels.endA || 'the other end'}?`,
      options: [labels.endB, labels.endA].filter(Boolean),
    };
  }

  // 2b. Several petrol pumps of different companies: the caller can read the sign.
  //     One answer usually cuts 20+ pumps to a handful, so it beats generic questions.
  if (
    !answers.pumpBrand && !askedIds.has('pump_brand') &&
    candidates[0].type === 'petrol_pump' && candidates[1].type === 'petrol_pump' &&
    pumpBrands.length >= 2
  ) {
    const options = [...pumpBrands.slice(0, 3), "don't know"];
    return {
      needed: true,
      id: 'pump_brand',
      field: 'pumpBrand',
      question: `Which company is the petrol pump — ${pumpBrands.slice(0, 3).join(', ')}? Look at the big sign.`,
      options,
    };
  }

  // 3. Nearby supporting/roadside landmark that splits top two candidates (corridor landmarks only).
  if (!answers.nearbyType && !askedIds.has('nearby_landmark')) {
    const candidateSplitTypes = ['temple', 'school', 'hospital', 'bus_stop', 'junction'].filter(
      (t) => availableTypes.has(t) && nearbySplitScore(candidates[0], candidates[1], corridorLandmarks, t)
    );

    if (candidateSplitTypes.length > 0) {
      const topSplit = candidateSplitTypes.slice(0, 2);
      const options = [...topSplit, 'neither'];
      return {
        needed: true,
        id: 'nearby_landmark',
        field: 'nearbyType',
        question: `Is there a ${topSplit.map((t) => t.replace('_', ' ')).join(' or ')} nearby?`,
        options,
      };
    }
  }

  // 4. Multiple landmarks mentioned without clear relative order (before vs after).
  if (
    parsed?.landmarks?.length >= 2 &&
    !askedIds.has('landmark_relation') &&
    parsed.landmarks[0].type !== parsed.landmarks[1].type &&
    (!parsed.landmarks[0].relation || !parsed.landmarks[1].relation)
  ) {
    const aType = parsed.landmarks[0].type.replace('_', ' ');
    const bType = parsed.landmarks[1].type.replace('_', ' ');
    return {
      needed: true,
      id: 'landmark_relation',
      field: 'extraText',
      question: `Is the ${aType} before or after the ${bType}?`,
      options: [`before ${bType}`, `after ${bType}`],
    };
  }

  // 5. Same type with distinct real names — ask which specific landmark.
  if (!askedIds.has('specific_landmark')) {
    const specificQ = buildSpecificLandmarkQuestion(candidates);
    if (specificQ) return specificQ;
  }

  // 6. Opposite sides along the corridor when direction is known and top two sit on opposite sides.
  if (
    evaluatedDirs.length === 1 &&
    !askedIds.has('road_side') &&
    candidates[0].side &&
    candidates[1].side &&
    candidates[0].side !== candidates[1].side &&
    candidates[0].name !== candidates[1].name
  ) {
    return {
      needed: true,
      id: 'road_side',
      field: 'extraText',
      question: `Is the landmark on your side of the road or opposite you?`,
      options: ['my side', 'opposite side'],
    };
  }

  // 7. Fallback: ask for another recognizable landmark on the corridor — unless that
  // has already failed; then the dispatcher reviews the remaining candidates directly.
  if (extraExhausted) return exhaustedResult;
  return {
    needed: true,
    id: 'extra_landmark',
    field: 'extraText',
    question: `Can you identify another nearby landmark on the road (${formatCategoryList(availableTypes)})?`,
    options: [],
  };
}
