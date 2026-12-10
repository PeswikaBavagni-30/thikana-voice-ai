import { directionPatternsForLabel } from '../client/src/voice/places.js';
import {
  EXTRA_LANDMARKS,
  EXTRA_ORDINALS,
  EXTRA_RELATIONS,
  EXTRA_URGENT,
} from './lexicon.js';
/**
 * Rule-based offline parser for mixed Telugu / Hindi + English landmark descriptions.
 * Normalizes cross-script synonyms, ordinals, spatial relations, direction cues,
 * soft (non-proof) clues, and emergency urgency keywords.
 */

const LANDMARK_SYNONYMS = [
  // Petrol pump (including common ASR mishearing "petrol bank")
  {
    type: 'petrol_pump',
    patterns: [
      'petrol pump',
      'petrol bunk',
      'petrol bank',
      'petrol pamp',
      'petrol pump',
      'patrol pump',
      'patrol bunk',
      'diesel bunk',
      'fuel station',
      'gas station',
      'petrol station',
      'bunk',
      'pump',
      'పెట్రోల్ బంక్',
      'పెట్రోల్ పంప్',
      'పెట్రోల్ బాంక్',
      'पेट्रोल पंप',
      'पेट्रोल पम्प',
      'पेट्रोल बंक',
    ],
  },
  // School & College
  {
    type: 'school',
    patterns: [
      'high school',
      'primary school',
      'govt school',
      'government school',
      'zp school',
      'junior college',
      'degree college',
      'polytechnic college',
      'college',
      'school',
      'skool',
      'iskool',
      'schul',
      'badi',
      'pathshala',
      'paathshala',
      'vidyalaya',
      'పాఠశాల',
      'బడి',
      'స్కూల్',
      'కాలేజ్',
      'पाठशाला',
      'स्कूल',
      'कॉलेज',
      'विद्यालय',
    ],
  },
  // Temple
  {
    type: 'temple',
    patterns: [
      'hindu temple',
      'temple',
      'mandir',
      'mandiram',
      'gudi',
      'devalayam',
      'devastanamu',
      'గుడి',
      'దేవాలయం',
      'ఆలయం',
      'मंदिर',
      'मन्दिर',
    ],
  },
  // Hospital & Clinic
  {
    type: 'hospital',
    patterns: [
      'nursing home',
      'medical center',
      'medical centre',
      'primary health centre',
      'health center',
      'hospital',
      'clinic',
      'dispensary',
      'ఆసుపత్రి',
      'ఆస్పత్రి',
      'హాస్పిటల్',
      'दवाखाना',
      'अस्पताल',
      'हॉस्पिटल',
    ],
  },
  // Bus stop / Bus stand
  {
    type: 'bus_stop',
    patterns: [
      'bus stop',
      'bus stand',
      'bus station',
      'bus bay',
      'బస్ స్టాప్',
      'బస్ స్టాండ్',
      'बस स्टॉप',
      'बस स्टैंड',
    ],
  },
  // Junction / Crossroad / Circle
  {
    type: 'junction',
    patterns: [
      'motorway junction',
      'road junction',
      'junction',
      'crossroads',
      'crossroad',
      'x road',
      'x-road',
      'roundabout',
      'chaurasta',
      'chowrasta',
      'chouraha',
      'chowk',
      'చౌరస్తా',
      'కూడలి',
      'జంక్షన్',
      'चौक',
      'चौराहा',
      'जंक्शन',
    ],
  },
];

const ORDINAL_PATTERNS = [
  { value: 1, patterns: ['pehla', 'pehli', 'first', '1st', 'modati', 'modhati', 'మొదటి', 'पहला', 'पहली'] },
  { value: 2, patterns: ['doosra', 'doosre', 'doosri', 'dusra', 'dusre', 'dusri', 'second', '2nd', 'rendava', 'rendo', 'రెండవ', 'రెండో', 'दूसरा', 'दूसरे', 'दूसरी'] },
  { value: 3, patterns: ['teesra', 'teesre', 'teesri', 'tisra', 'tisre', 'tisri', 'third', '3rd', 'moodava', 'moodo', 'మూడవ', 'మూడో', 'तीसरा', 'तीसरे', 'तीसरी'] },
  { value: 4, patterns: ['chautha', 'chauthe', 'chauthi', 'fourth', '4th', 'nalugava', 'నాలుగవ', 'चौथा', 'चौथे'] },
  { value: 5, patterns: ['panchva', 'panchve', 'fifth', '5th', 'aidava', 'ఐదవ', 'पांचवा'] },
];

const RELATION_PATTERNS = [
  {
    relation: 'between',
    patterns: [
      'ke beech mein',
      'ke beech',
      'beech mein',
      'in between',
      'between',
      'madhyalo',
      'madhya lo',
      'madhya',
      'మధ్యలో',
      'మధ్య',
      'के बीच में',
      'के बीच',
      'बीच में',
    ],
  },
  {
    relation: 'after',
    patterns: [
      'ke baad',
      'baad mein',
      'baad',
      'after',
      'past',
      'crossed',
      'taruvata',
      'tarvata',
      'tharuvaatha',
      'tharvatha',
      'తర్వాత',
      'తరువాత',
      'के बाद',
    ],
  },
  {
    relation: 'before',
    patterns: [
      'ke pehle',
      'se pehle',
      'pehle',
      'before',
      'prior to',
      'ahead of',
      'mundhu',
      'mundu',
      'ముందు',
      'के पहले',
      'से पहले',
      'पहले',
    ],
  },
  {
    relation: 'near',
    patterns: [
      'ke paas',
      'paas mein',
      'paas',
      'nearby',
      'near',
      'next to',
      'beside',
      'adjacent',
      'daggara',
      'daggira',
      'pakkana',
      'దగ్గర',
      'పక్కన',
      'के पास',
      'पास',
    ],
  },
  {
    relation: 'at',
    patterns: [
      'right at',
      'exactly at',
      'located at',
      'at the',
      'at',
    ],
  },
  {
    relation: 'behind',
    patterns: [
      'ke peeche',
      'ke piche',
      'peeche',
      'piche',
      'behind',
      'back of',
      'venaka',
      'venakala',
      'వెనక',
      'వెనుక',
      'के पीछे',
      'पीछे',
    ],
  },
  {
    relation: 'opposite',
    patterns: [
      'ke saamne',
      'ke samne',
      'saamne',
      'samne',
      'opposite',
      'across from',
      'facing',
      'edurugaa',
      'eduruga',
      'ఎదురుగా',
      'के सामने',
      'सामने',
    ],
  },
];

const DIRECTION_CUES = [
  { label: 'town side', patterns: ['town side', 'towards town', 'city side', 'town vaipu', 'town taraf'] },
  { label: 'highway', patterns: ['highway', 'nh44', 'nh 44', 'nh-44', 'హైవే', 'हाईवे'] },
];

const SOFT_CLUE_PATTERNS = [
  'bade peepal',
  'peepal',
  'pipal',
  'banyan',
  'bargad',
  'neem',
  'ravi chettu',
  'marri chettu',
  'chettu',
  'tree',
  'blue house',
  'neela ghar',
  'well',
  'baavi',
  'kuan',
  'water tank',
  'tea stall',
];

const URGENT_PATTERNS = [
  'saans nahi',
  'sans nahi',
  'saans nahin',
  'not breathing',
  'no breathing',
  'khoon',
  'bleeding',
  'behosh',
  'unconscious',
  'accident',
  'crash',
  'heart attack',
  'oopiri',
  'upiri',
  'palat',
  'gaadi palat',
  'takkar',
  'collision',
  'raktham',
  'pramadam',
  'ఊపిరి',
  'రక్తం',
  'सांस नहीं',
  'खून',
  'बेहोश',
];

// ---- Multilingual merge (see lexicon.js) ----
for (const group of LANDMARK_SYNONYMS) {
  group.patterns.push(...(EXTRA_LANDMARKS[group.type] || []));
}
for (const group of ORDINAL_PATTERNS) {
  group.patterns.push(...(EXTRA_ORDINALS[group.value] || []));
}
for (const group of RELATION_PATTERNS) {
  group.patterns.push(...(EXTRA_RELATIONS[group.relation] || []));
}
// Road-end direction cues come from the loaded road (data/road.json endA/endB).
let endCues = [];
/**
 * Sets the two road-end labels (e.g. "Hyderabad side", "Bengaluru side") the parser
 * recognises as travel-direction cues. Called by the data loader.
 */
export function setRoadEndLabels(labels) {
  protectFuzzyWords([labels?.endA, labels?.endB]);
  endCues = [labels?.endA, labels?.endB]
    .filter(Boolean)
    .map((label) => ({ label, patterns: [label.toLowerCase(), ...directionPatternsForLabel(label)] }));
}
URGENT_PATTERNS.push(...EXTRA_URGENT);

// ---- Fuzzy correction for ASR mishearings of romanized words ----
const FUZZY_VOCAB = new Set();
for (const list of [
  ...LANDMARK_SYNONYMS.map((g) => g.patterns),
  ...ORDINAL_PATTERNS.map((g) => g.patterns),
  ...RELATION_PATTERNS.map((g) => g.patterns),
  URGENT_PATTERNS,
]) {
  for (const p of list) {
    for (const w of p.replace(/\*$/, '').split(/\s+/)) {
      if (/^[a-z]{5,}$/.test(w)) FUZZY_VOCAB.add(w);
    }
  }
}
// Words that must never be "corrected" into a landmark or relation term.
const FUZZY_STOP = new Set([
  'there', 'where', 'please', 'happen', 'people', 'little', 'police',
  'nahin', 'abhi', 'jaldi', 'bahut', 'mujhe', 'pakka', 'humko', 'hamko',
  'yahan', 'wahan', 'idhar', 'udhar', 'nenu', 'maaku', 'ikkada', 'akkada',
]);

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Replaces near-miss romanized tokens (e.g. "petrl", "skhool", "tarvatha")
 * with the closest known vocabulary word. 1 edit for 5-7 letters, 2 for 8+.
 */
// Place and road-end names of loaded corridors ("Narsingi") are real words, not mishearings.
const FUZZY_PROTECTED = new Set();
export function protectFuzzyWords(texts = []) {
  for (const t of texts) {
    for (const w of String(t || '').toLowerCase().split(/[^a-z]+/)) if (w.length >= 5) FUZZY_PROTECTED.add(w);
  }
}

export function fuzzyCorrect(text) {
  return text.replace(/[A-Za-z]{5,}/g, (word) => {
    const w = word.toLowerCase();
    if (FUZZY_VOCAB.has(w) || FUZZY_STOP.has(w) || FUZZY_PROTECTED.has(w)) return word;
    const max = w.length >= 8 ? 2 : 1;
    let best = null;
    let bestD = max + 1;
    for (const v of FUZZY_VOCAB) {
      if (v[0] !== w[0]) continue; // first letter is rarely misheard
      const d = editDistance(w, v, max);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best && bestD <= max ? best : word;
  });
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const REGEX_CACHE = new Map();
// Cheap pre-check before running a boundary regex: the regex can only match if the
// phrase's literal text (case-folded, whitespace-collapsed, '*' stem marker removed)
// occurs in the input. Skipping impossible patterns avoids running hundreds of heavy
// Unicode-property regexes per parse (this cut parse time from ~1–2s to milliseconds).
const FOLD_CACHE = new Map();
function fold(text) {
  let f = FOLD_CACHE.get(text);
  if (f === undefined) {
    f = String(text).toLowerCase().replace(/\s+/g, ' ');
    if (FOLD_CACHE.size > 2000) FOLD_CACHE.clear();
    FOLD_CACHE.set(text, f);
  }
  return f;
}
function mayContain(text, phrase) {
  const needle = fold(phrase.endsWith('*') ? phrase.slice(0, -1) : phrase).trim();
  return !needle || fold(text).includes(needle);
}

function buildBoundaryRegex(phrase, global = false) {
  const key = (global ? 'g:' : 'n:') + phrase;
  let re = REGEX_CACHE.get(key);
  if (!re) {
    re = compileBoundaryRegex(phrase, global);
    REGEX_CACHE.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

function compileBoundaryRegex(phrase, global = false) {
  const flags = global ? 'giu' : 'iu';
  if (phrase.endsWith('*')) {
    // Stem: allow attached suffixes (agglutinative languages), consume rest of word.
    const stem = escapeRegex(phrase.slice(0, -1)).replace(/\s+/g, '\\s+');
    return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${stem}[\\p{L}\\p{M}]*`, flags);
  }
  const escaped = escapeRegex(phrase).replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, flags);
}

/**
 * Finds all non-overlapping landmark matches in the text ordered by position,
 * including any session-saved custom landmark names.
 *
 * @param {string} text
 * @param {Array<{ name: string }>} [customLandmarks]
 * @returns {Array<{ type: string, start: number, end: number, matched: string, customName?: string }>}
 */
function findLandmarkMentions(text, customLandmarks = []) {
  const candidates = [];

  for (const group of LANDMARK_SYNONYMS) {
    for (const phrase of group.patterns) {
      if (!mayContain(text, phrase)) continue;
      const regex = buildBoundaryRegex(phrase, true);
      for (const match of text.matchAll(regex)) {
        candidates.push({
          type: group.type,
          start: match.index,
          end: match.index + match[0].length,
          matched: match[0],
        });
      }
    }
  }

  for (const custom of customLandmarks) {
    const customName = typeof custom?.name === 'string' ? custom.name.trim() : '';
    if (!customName) continue;
    const regex = buildBoundaryRegex(customName, true);
    for (const match of text.matchAll(regex)) {
      candidates.push({
        type: 'custom',
        customName,
        start: match.index,
        end: match.index + match[0].length,
        matched: match[0],
      });
    }
  }

  // Prefer longer matches when spans overlap (e.g., "petrol pump" over "pump")
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    return (b.end - b.start) - (a.end - a.start);
  });

  const accepted = [];
  for (const item of candidates) {
    const overlaps = accepted.some(
      (prev) => item.start < prev.end && item.end > prev.start
    );
    if (!overlaps) {
      accepted.push(item);
    }
  }

  return accepted;
}

/**
 * Extracts an ordinal number immediately preceding a landmark mention.
 *
 * @param {string} prefixText
 * @returns {{ ordinal: number | null, offset: number }}
 */
function extractLeadingOrdinal(prefixText) {
  let best = { ordinal: null, start: -1 };

  for (const group of ORDINAL_PATTERNS) {
    for (const phrase of group.patterns) {
      if (!mayContain(prefixText, phrase)) continue;
      const regex = buildBoundaryRegex(phrase, true);
      for (const match of prefixText.matchAll(regex)) {
        if (match.index > best.start) {
          best = { ordinal: group.value, start: match.index };
        }
      }
    }
  }

  const digitOrdRegex = /(?<![\p{L}\p{M}\p{N}])(\d+)(?:st|nd|rd|th)(?![\p{L}\p{M}\p{N}])/giu;
  for (const match of prefixText.matchAll(digitOrdRegex)) {
    if (match.index > best.start) {
      best = { ordinal: Number(match[1]), start: match.index };
    }
  }

  return { ordinal: best.ordinal, offset: best.start };
}

const PREFIX_ONLY_PATTERNS = new Set([
  'between', 'in between',
  'after', 'past', 'crossed',
  'before', 'prior to', 'ahead of',
  'near', 'next to', 'beside', 'adjacent',
  'right at', 'exactly at', 'located at', 'at the', 'at',
  'behind', 'back of',
  'opposite', 'across from', 'facing',
]);

/**
 * Extracts a spatial relation immediately following (postposition) or preceding (English preposition)
 * a landmark mention.
 *
 * @param {string} prefixText
 * @param {string} suffixText
 * @param {boolean} [hasNextLandmark]
 * @returns {{ relation: string | null, suffixConsume: number, source: 'suffix' | 'prefix' | null }}
 */
function extractRelation(prefixText, suffixText, hasNextLandmark = false) {
  // Check trailing postpositions first (Hindi/Telugu style: "petrol pump ke baad")
  let bestSuffix = { relation: null, index: Infinity, length: 0 };
  for (const group of RELATION_PATTERNS) {
    if (group.relation === 'at') continue; // 'at' is a leading preposition only
    for (const phrase of group.patterns) {
      if (PREFIX_ONLY_PATTERNS.has(phrase)) continue;
      if (phrase === 'nearby' && hasNextLandmark) continue;
      if (!mayContain(suffixText, phrase)) continue;
      const regex = buildBoundaryRegex(phrase, false);
      const match = suffixText.match(regex);
      if (match && match.index < bestSuffix.index) {
        // Ensure the relation appears close to the landmark (not across another clause)
        const between = suffixText.slice(0, match.index).trim();
        if (between.length <= 12 && !/[,;]/.test(between)) {
          bestSuffix = {
            relation: group.relation,
            index: match.index,
            length: match[0].length,
          };
        }
      }
    }
  }

  if (bestSuffix.relation) {
    return {
      relation: bestSuffix.relation,
      suffixConsume: bestSuffix.index + bestSuffix.length,
      source: 'suffix',
    };
  }

  // Fallback: check leading preposition ("near school", "after petrol pump", "at the school", "before temple")
  let bestPrefix = { relation: null, index: -1 };
  for (const group of RELATION_PATTERNS) {
    for (const phrase of group.patterns) {
      if (!mayContain(prefixText, phrase)) continue;
      const regex = buildBoundaryRegex(phrase, true);
      for (const match of prefixText.matchAll(regex)) {
        const trailing = prefixText.slice(match.index + match[0].length).trim();
        const maxTrail = group.relation === 'at' ? 6 : 16;
        if (trailing.length <= maxTrail && match.index > bestPrefix.index) {
          bestPrefix = { relation: group.relation, index: match.index };
        }
      }
    }
  }

  return {
    relation: bestPrefix.relation,
    suffixConsume: 0,
    source: bestPrefix.relation ? 'prefix' : null,
  };
}

/**
 * Builds the structured incidentContext object preserving original transcript,
 * parsed references, relationships, direction, soft clues, and placeholders for
 * downstream resolution and clarification history.
 */
export function createIncidentContext({
  originalTranscript,
  normalizedTranscript,
  landmarks,
  betweenPairs = [],
  direction,
  soft,
  urgent,
}) {
  const relationships = [];
  for (let i = 0; i < landmarks.length; i += 1) {
    const lm = landmarks[i];
    if (lm.relation && lm.relation !== 'between') {
      relationships.push({
        relation: lm.relation,
        referenceIndex: i,
        type: lm.type,
        ordinal: lm.ordinal,
        ref: lm.ref,
      });
    }
  }
  for (const [a, b] of betweenPairs) {
    relationships.push({
      relation: 'between',
      referenceIndices: [a, b],
      types: [landmarks[a]?.type, landmarks[b]?.type],
      refs: [landmarks[a]?.ref, landmarks[b]?.ref],
    });
  }

  return {
    originalTranscript: originalTranscript || '',
    normalizedTranscript: normalizedTranscript || '',
    references: landmarks.map((lm, index) => ({
      index,
      type: lm.type,
      ordinal: lm.ordinal,
      relation: lm.relation,
      ref: lm.ref,
      customName: lm.customName || null,
    })),
    categories: [...new Set(landmarks.map((lm) => lm.type))],
    ordinals: landmarks
      .map((lm, index) => (lm.ordinal != null ? { index, type: lm.type, ordinal: lm.ordinal } : null))
      .filter(Boolean),
    relationships,
    betweenPairs,
    direction: direction || null,
    softClues: [...soft],
    urgent: Boolean(urgent),
    supportingLandmarks: [],
    candidates: [],
    evidenceUsed: [],
    unresolvedAmbiguities: [],
    clarificationHistory: [],
  };
}

/**
 * Parses a caller's mixed-language description into structured landmark clues,
 * travel direction cue, soft (non-proof) visual clues, urgency flag, and
 * a full incidentContext object.
 *
 * @param {string} text
 * @param {string} [_lang]
 * @param {Array<any>} [customLandmarks]
 */
export function parseTranscript(text, _lang = 'mixed', customLandmarks = []) {
  const rawText = typeof text === 'string' ? text.trim() : '';
  const input = rawText ? fuzzyCorrect(rawText) : '';
  if (!input) {
    const emptyCtx = createIncidentContext({
      originalTranscript: rawText,
      normalizedTranscript: '',
      landmarks: [],
      betweenPairs: [],
      direction: null,
      soft: [],
      urgent: false,
    });
    return {
      landmarks: [],
      direction: null,
      soft: [],
      urgent: false,
      incidentContext: emptyCtx,
    };
  }

  // Words inside a direction phrase ("towards IFFCO Chowk", "Silk Board side") are not landmarks.
  const directionSpans = [];
  for (const cue of endCues) {
    for (const p of cue.patterns) {
      if (!mayContain(input, p)) continue;
      const re = buildBoundaryRegex(p, true);
      let m;
      while ((m = re.exec(input)) !== null) {
        directionSpans.push([m.index, m.index + m[0].length]);
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }
  }
  const mentions = findLandmarkMentions(input, customLandmarks)
    .filter((mm) => !directionSpans.some(([a, b]) => mm.start >= a && mm.end <= b));
  const landmarks = [];
  const relationSources = [];
  let consumedEnd = 0;

  for (let i = 0; i < mentions.length; i += 1) {
    const current = mentions[i];
    const prevEnd = i === 0 ? 0 : mentions[i - 1].end;
    const prefixStart = Math.max(prevEnd, consumedEnd);
    const nextStart = i + 1 < mentions.length ? mentions[i + 1].start : input.length;

    const prefixWindow = input.slice(prefixStart, current.start);
    const suffixWindow = input.slice(current.end, nextStart);

    const { ordinal, offset } = extractLeadingOrdinal(prefixWindow);
    const { relation, suffixConsume, source } = extractRelation(
      prefixWindow,
      suffixWindow,
      i + 1 < mentions.length
    );

    const refStart = offset >= 0 ? prefixStart + offset : current.start;
    const refEnd = current.end + suffixConsume;
    const ref = input.slice(refStart, refEnd).trim();
    if (suffixConsume > 0) {
      consumedEnd = refEnd;
    }

    const entry = {
      type: current.type,
      ordinal,
      relation,
      ref,
    };
    if (current.customName) {
      entry.customName = current.customName;
    }
    landmarks.push(entry);
    relationSources.push(source);
  }

  // Pair adjacent landmarks joined by "and"/"aur"/"mariyu" when one carries 'between'.
  const betweenPairs = [];
  for (let i = 0; i < landmarks.length; i += 1) {
    if (landmarks[i].relation !== 'between') continue;
    if (relationSources[i] === 'prefix' && i + 1 < landmarks.length) {
      const gap = input.slice(mentions[i].end, mentions[i + 1].start);
      if (/\b(and|aur|mariyu|ya)\b|[&,]/i.test(gap)) {
        landmarks[i + 1].relation = landmarks[i + 1].relation || 'between';
        betweenPairs.push([i, i + 1]);
      }
    } else if (relationSources[i] === 'suffix' && i - 1 >= 0) {
      const gap = input.slice(mentions[i - 1].end, mentions[i].start);
      if (/\b(and|aur|mariyu|ya)\b|[&,]/i.test(gap)) {
        landmarks[i - 1].relation = landmarks[i - 1].relation || 'between';
        betweenPairs.push([i - 1, i]);
      }
    }
  }

  // When the caller names more than one direction ("Bengaluru side... no sorry, Hyderabad
  // side"), the LAST one stated is their correction, so it wins.
  let direction = null;
  let directionPos = -1;
  for (const cue of [...endCues, ...DIRECTION_CUES]) {
    for (const p of cue.patterns) {
      if (!mayContain(input, p)) continue;
      const re = buildBoundaryRegex(p, true);
      let m;
      const generic = !endCues.includes(cue);
      while ((m = re.exec(input)) !== null) {
        // "city side" inside "Electronic City side": the road's own end name wins.
        const inside = generic && directionSpans.some(([a, b]) => m.index >= a && m.index + m[0].length <= b);
        if (!inside && m.index > directionPos) {
          directionPos = m.index;
          direction = cue.label;
        }
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }
  }

  const soft = [];
  for (const pattern of SOFT_CLUE_PATTERNS) {
    const match = mayContain(input, pattern) && input.match(buildBoundaryRegex(pattern, false));
    if (match) {
      const normalized = pattern;
      if (!soft.includes(normalized)) {
        soft.push(normalized);
      }
    }
  }

  const urgent = URGENT_PATTERNS.some((p) => mayContain(input, p) && buildBoundaryRegex(p, false).test(input));

  const incidentContext = createIncidentContext({
    originalTranscript: rawText,
    normalizedTranscript: input,
    landmarks,
    betweenPairs,
    direction,
    soft,
    urgent,
  });

  return {
    landmarks,
    direction,
    soft,
    urgent,
    incidentContext,
  };
}
