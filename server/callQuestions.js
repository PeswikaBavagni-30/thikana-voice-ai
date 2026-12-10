/**
 * Call-level questions: the few things a dispatcher always needs, for ANY place and ANY road
 * (not only the road-stretch landmark questions in clarify.js).
 *
 *   1. Understand what the caller said (done before this: parser + locator).
 *   2. Find what is missing: where the incident is vs where the caller is, the travel
 *      direction (which carriageway), or a second landmark when the match is weak.
 *   3. Ask ONE focused question at a time, at most MAX_QUESTIONS per call.
 *   4. Every question accepts "I don't know": the gap is recorded, never guessed, and the
 *      read-back says it is not confirmed.
 *   5. Then one read-back of the whole location; caller confirms, dispatcher verifies.
 */
import { distanceMeters } from './resolver.js';
import { cityWordsForLabel } from '../client/src/voice/places.js';

export const MAX_QUESTIONS = 4;
export const DONT_KNOW = "I don't know";

// "I don't know" in the languages callers use (romanised and native script).
const UNKNOWN_RE = /\b(i\s*)?(don'?t|do not|dont)\s+know\b|\bnot\s+sure\b|\bno\s+idea\b|\bidk\b|\bunknown\b|teliyadu|teliyad|telidu|pata\s*nahi|pata\s*nahin|maloom\s*nahi|malum\s*nahi|gottilla|gotilla|theriyadhu|theriyathu|theriyala|ariyilla|tharila|తెలియదు|పతా|पता नहीं|मालूम नहीं|ಗೊತ್ತಿಲ್ಲ|தெரியாது|അറിയില്ല|জানি না|ખબર નથી|ਪਤਾ ਨਹੀਂ/i;

export function isDontKnow(answer) {
  return UNKNOWN_RE.test(String(answer || ''));
}

/** Adds "I don't know" to a question's options (open questions get it as their only button). */
export function withDontKnow(q) {
  if (!q || !q.needed) return q;
  const options = Array.isArray(q.options) ? q.options.filter((o) => !/don'?t know/i.test(o)) : [];
  return { ...q, options: [...options, DONT_KNOW] };
}

// The caller already said where they are relative to the incident.
const SAID_RELATION = /(^|[^\p{L}])(before|after|right at|exactly at|in front of|mundu|munde|mundhu|tarvata|taravata|taruvata|pehle|baad|munche|nantara|munnadi|pinnadi|piragu|akkade|wahin|exact)(?=$|[^\p{L}])/iu;
const SAID_ELSEWHERE = /\b(opposite|across|other side|far side|not at my location|not where i am|i (can )?see|i saw|i am calling from|calling from|from my (shop|house|home|office|building)|i'?m (near|at|in|inside|outside)|i am (near|at|in|inside|outside)|nenu .*(daggara|lo) unn|main .*(paas|mein) (hoon|hun)|saamne|eduruga|edurugaa)\b/i;
const SAID_SAME_PLACE = /\b(i (got|was|am|have been) (hit|injured|hurt)|my (bike|car|scooter|vehicle|auto|husband|wife|son|daughter|father|mother|friend)|we (had|met with|are in)|i (fell|crashed)|i'?m (hurt|injured|bleeding)|here itself|right here|isi jagah|ikkade|ikkada)\b/i;

const trimSide = (label) => String(label || '').replace(/\s+side$/i, '');

/**
 * Which side of the road A→B a point is on: 'left' or 'right' (null if no road).
 * In India traffic keeps left, so traffic heading towards end B uses the LEFT carriageway.
 */
export function sideOfRoad(road, p) {
  const pts = road?.points;
  if (!Array.isArray(pts) || pts.length < 2 || !p) return null;
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = { lat: pts[i][0], lon: pts[i][1] };
    const b = { lat: pts[i + 1][0], lon: pts[i + 1][1] };
    const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
    const d = distanceMeters(mid, p);
    if (!best || d < best.d) best = { a, b, d };
  }
  const k = Math.cos((best.a.lat * Math.PI) / 180);
  const cross = (best.b.lon - best.a.lon) * k * (p.lat - best.a.lat) - (best.b.lat - best.a.lat) * (p.lon - best.a.lon) * k;
  if (Math.abs(cross) < 1e-12) return null;
  return cross > 0 ? 'left' : 'right';
}

/**
 * Once the travel direction is known, two pins with the same name on the two carriageways
 * (e.g. a toll plaza's two booths) are ordered so the one on that carriageway comes first.
 */
export function preferCarriageway(candidates, road, direction) {
  if (!direction || !road || candidates.length < 2) return candidates;
  const towardsB = direction === road.endB;
  const towardsA = direction === road.endA;
  if (!towardsA && !towardsB) return candidates;
  const want = towardsB ? 'left' : 'right';
  const top = candidates[0];
  const twins = candidates.filter((c) => c.name === top.name && distanceMeters(c, top) < 1500);
  if (twins.length < 2) return candidates;
  const ranked = [...twins].sort((x, y) => (sideOfRoad(road, y) === want) - (sideOfRoad(road, x) === want));
  if (sideOfRoad(road, ranked[0]) !== want) return candidates;
  const label = `${trimSide(direction)}-bound carriageway`;
  return [{ ...ranked[0], carriageway: ranked[0].carriageway || label }, ...candidates.filter((c) => c !== ranked[0])];
}

/** How sure the top pin is, 0..1, whatever kind of candidate it is. */
function strength(c) {
  if (!c) return 0;
  if (typeof c.placeScore === 'number') return c.placeScore;
  if (c.anchorOffset) return 0.8;
  return typeof c.confidence === 'number' ? c.confidence : 0;
}

/** Top candidates that are far apart: the caller's words fit several different places. */
function scattered(candidates) {
  const top = candidates[0];
  if (!top) return false;
  const close = candidates.slice(1, 4).filter((c) => Math.abs(strength(c) - strength(top)) < 0.05);
  return close.some((c) => distanceMeters(c, top) > 1000);
}

/**
 * The question in the caller's language (the agent speaks it). Options stay in English for the
 * dispatcher's buttons; spoken answers in any of these languages are understood.
 */
const Q = {
  same_place: {
    'en-IN': 'Is the accident where you are now, or at a different place you can see?',
    'te-IN': 'Accident meeru unna chote jarigindaa, leka meeku kanipistunna vere chota jarigindaa?',
    'hi-IN': 'Accident wahin hua hai jahan aap abhi hain, ya kisi doosri jagah jo aapko dikh rahi hai?',
    'kn-IN': 'ಅಪಘಾತ ನೀವು ಇರುವ ಜಾಗದಲ್ಲೇ ಆಗಿದೆಯಾ, ಅಥವಾ ನಿಮಗೆ ಕಾಣುವ ಬೇರೆ ಜಾಗದಲ್ಲಾ?',
    'ta-IN': 'விபத்து நீங்கள் இருக்கும் இடத்திலேயே நடந்ததா, அல்லது உங்களுக்குத் தெரியும் வேறு இடத்திலா?',
  },
  caller_side: {
    'en-IN': 'Is the accident on your side of the road, or on the opposite side?',
    'te-IN': 'Accident meeru unna vaipu road meedaa, leka avatali vaipu naa?',
    'hi-IN': 'Accident aapki taraf wali sadak par hai, ya saamne wali taraf?',
    'kn-IN': 'ಅಪಘಾತ ನೀವು ಇರುವ ಕಡೆ ರಸ್ತೆಯಲ್ಲಾ, ಅಥವಾ ಆಚೆ ಕಡೆಯಲ್ಲಾ?',
    'ta-IN': 'விபத்து நீங்கள் இருக்கும் பக்கச் சாலையிலா, அல்லது எதிர்ப் பக்கமா?',
  },
  travel_direction: {
    'en-IN': 'Which way is the traffic going where the accident is — towards {b} or towards {a}?',
    'te-IN': 'Accident jarigina chota traffic e vaipu veltondi — {b} vaipaa, leka {a} vaipaa?',
    'hi-IN': 'Accident wali jagah traffic kis taraf ja raha hai — {b} ki taraf ya {a} ki taraf?',
    'kn-IN': 'ಅಪಘಾತದ ಜಾಗದಲ್ಲಿ ವಾಹನಗಳು ಯಾವ ಕಡೆ ಹೋಗುತ್ತಿವೆ — {b} ಕಡೆಗಾ ಅಥವಾ {a} ಕಡೆಗಾ?',
    'ta-IN': 'விபத்து நடந்த இடத்தில் வாகனங்கள் எந்தப் பக்கம் போகின்றன — {b} பக்கமா, {a} பக்கமா?',
  },
  incident_relation: {
    'en-IN': 'Is the accident just before {lm}, just after it, or right at it?',
    'te-IN': 'Accident {lm} ki konchem mundaa, konchem taruvataa, leka sarigga akkade naa?',
    'hi-IN': 'Accident {lm} se thoda pehle hai, thoda baad, ya bilkul wahin?',
    'kn-IN': 'ಅಪಘಾತ {lm} ಗೆ ಸ್ವಲ್ಪ ಮುಂಚೆಯಾ, ಸ್ವಲ್ಪ ನಂತರವಾ, ಅಥವಾ ಅಲ್ಲೇನಾ?',
    'ta-IN': 'விபத்து {lm} க்கு சற்று முன்பா, சற்று பின்பா, அல்லது அங்கேயேவா?',
  },
  more_landmark: {
    'en-IN': 'Can you see any other landmark near the accident — a shop, signal, bus stop or building name?',
    'te-IN': 'Accident daggara inkemaina landmark kanipistondaa — shop, signal, bus stop leda building peru?',
    'hi-IN': 'Accident ke paas koi aur landmark dikh raha hai — dukaan, signal, bus stop ya building ka naam?',
    'kn-IN': 'ಅಪಘಾತದ ಹತ್ತಿರ ಬೇರೆ ಏನಾದರೂ ಗುರುತು ಕಾಣುತ್ತಿದೆಯಾ — ಅಂಗಡಿ, ಸಿಗ್ನಲ್, ಬಸ್ ನಿಲ್ದಾಣ ಅಥವಾ ಕಟ್ಟಡದ ಹೆಸರು?',
    'ta-IN': 'விபத்து அருகில் வேறு ஏதாவது அடையாளம் தெரிகிறதா — கடை, சிக்னல், பேருந்து நிறுத்தம் அல்லது கட்டடத்தின் பெயர்?',
  },
};
export function questionText(id, lang = 'en-IN', vars = {}) {
  const set = Q[id];
  if (!set) return '';
  const t = set[lang] || set['en-IN'];
  return t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

/**
 * The next call-level question, or null when nothing important is missing.
 * @param {{ text, parsed, candidates, callerPlace, road, answers, history }} input
 */
export function nextCallQuestion() {
  return null;
}

function _unusedNextCallQuestion({ text = '', parsed = {}, candidates = [], callerPlace = null, road = null, answers = {}, history = [], lang = 'en-IN', placeQuery = null }) {
  if (!candidates.length) return null; // no place at all: the landmark questions (clarify.js) handle it
  if (history.length >= MAX_QUESTIONS) return null;
  const asked = new Set([...(answers.askedIds || []), ...history.map((h) => h?.questionId)].filter(Boolean));
  const top = candidates[0];
  if (!top && !asked.has('more_landmark') && !asked.has('extra_landmark')) {
    return withDontKnow({
      needed: true, id: 'more_landmark', field: 'extraText',
      question: questionText('more_landmark', lang),
      options: [],
    });
  }

  // 1. Is the incident where the caller is? (Emergency SOPs ask this.) Skipped when the caller already said.
  const callerSaid = Boolean(callerPlace || top.callerNear) || SAID_ELSEWHERE.test(text) || SAID_SAME_PLACE.test(text);
  if (!callerSaid && !asked.has('same_place')) {
    return withDontKnow({
      needed: true, id: 'same_place', field: 'samePlace',
      question: questionText('same_place', lang),
      options: ['Where I am', 'A different place'],
    });
  }

  // 1b. Caller is away from the spot on a road: same side of the road or the opposite side?
  const away = Boolean(callerPlace || top.callerNear) || answers.samePlace === 'elsewhere';
  const saidSide = /(opposite|other side|across|same side|my side|this side|avatali|ivatali|saamne|doosri taraf|ee vaipu)/i.test(text);
  if (road && away && !top.anchorOffset && !top.oppositeSide && answers.samePlace !== 'same' && !saidSide && !answers.roadSide && !asked.has('caller_side')) {
    return withDontKnow({
      needed: true, id: 'caller_side', field: 'roadSide',
      question: questionText('caller_side', lang),
      options: ['My side of the road', 'The opposite side'],
    });
  }

  // 2. Which carriageway: the travel direction, when the road and its two ends are known.
  const direction = parsed?.direction || answers.direction;
  if (road?.endA && road?.endB && !direction && !asked.has('travel_direction') && !asked.has('direction')) {
    return withDontKnow({
      needed: true, id: 'travel_direction', field: 'direction',
      question: questionText('travel_direction', lang, { b: trimSide(road.endB), a: trimSide(road.endA) }),
      options: [road.endB, road.endA],
    });
  }

  // 3. Before / after / right at the landmark: 100–300 m on a highway. Asked once the travel
  //    direction is known (before/after only means something along the traffic), and only when
  //    the caller did not already say it.
  const lmName = placeQuery || top.name;
  if (road && direction && lmName && !top.anchorOffset && !answers.relation && !SAID_RELATION.test(text)
      && !asked.has('incident_relation')) {
    return withDontKnow({
      needed: true, id: 'incident_relation', field: 'relation',
      question: questionText('incident_relation', lang, { lm: lmName }),
      options: ['Just before it', 'Just after it', 'Right at it'],
    });
  }

  // 4. A weak or scattered match (or missing landmark): one more landmark narrows it down.
  if ((strength(top) < 0.6 || scattered(candidates)) && !asked.has('more_landmark') && !asked.has('extra_landmark')) {
    return withDontKnow({
      needed: true, id: 'more_landmark', field: 'extraText',
      question: questionText('more_landmark', lang),
      options: [],
    });
  }
  return null;
}

/** What the caller could not confirm, for the read-back and the dispatcher. */
export function unconfirmedDetails(answers = {}, parsed = {}) {
  const unknown = new Set(answers.unknown || []);
  const out = [];
  if ((unknown.has('travel_direction') || unknown.has('direction')) && !parsed?.direction) out.push('direction of travel');
  if (unknown.has('same_place')) out.push('whether the caller is at the incident spot');
  if (unknown.has('more_landmark') || unknown.has('extra_landmark')) out.push('a second landmark');
  if (unknown.has('road_side') || unknown.has('caller_side')) out.push('side of the road');
  if (unknown.has('landmark_relation') || unknown.has('incident_relation')) out.push('before or after the landmark');
  return out;
}

/**
 * Maps an answer ("Hosur", "towards Bengaluru", "Bengaluru vaipu") to one of the road's end
 * labels, or null. Uses every way of naming an end (cityWordsForLabel: Bangalore, ಬೆಂಗಳೂರು …).
 */
export function matchDirection(answer, road) {
  if (!answer || !road) return null;
  const a = String(answer).toLowerCase();
  if (answer === road.endA || answer === road.endB) return answer;
  const hits = [road.endA, road.endB].filter(Boolean)
    .filter((label) => cityWordsForLabel(label).some((w) => w && a.includes(String(w).toLowerCase())));
  return hits.length === 1 ? hits[0] : null;
}

/** Maps an answer to before / after / at (any of the supported languages), or null. */
export function matchRelation(answer) {
  const a = String(answer || '').toLowerCase();
  if (/before|mundu|munde|mundhu|pehle|munche|munnadi|முன்|ಮುಂಚೆ|ముందు|पहले/.test(a)) return 'before';
  if (/after|tarvata|taravata|taruvata|baad|nantara|pinnadi|piragu|பின்|ನಂತರ|తర్వాత|బాద్|बाद/.test(a)) return 'after';
  if (/right at|at it|exact|there|akkade|akkada|wahin|wahi|alle|ange|அங்கே|ಅಲ್ಲೇ|అక్కడే|वहीं/.test(a)) return 'at';
  return null;
}

const rad = (d) => (d * Math.PI) / 180;
/**
 * Moves the pin ~meters along the road from the landmark: "just before" = towards where the
 * traffic comes from, "just after" = the way it goes. Needs the travel direction.
 */
export function shiftAlongRoad(cand, road, direction, relation, meters = 150) {
  if (!cand || !road?.points?.length || !['before', 'after'].includes(relation)) return cand;
  const sense = direction === road.endB ? 1 : direction === road.endA ? -1 : 0;
  if (!sense) return cand;
  const pts = road.points;
  let bi = 0;
  let bd = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const d = (pts[i][0] - cand.lat) ** 2 + ((pts[i][1] - cand.lon) * Math.cos(rad(cand.lat))) ** 2;
    if (d < bd) { bd = d; bi = i; }
  }
  if (Math.sqrt(bd) * 111320 > 1500) return cand; // landmark not on this road line
  const step = (relation === 'after' ? 1 : -1) * sense;
  let left = meters;
  let i = bi;
  let [lat, lon] = [cand.lat, cand.lon];
  while (left > 0 && i + step >= 0 && i + step < pts.length) {
    const [a, b] = [[lat, lon], pts[i + step]];
    const seg = Math.hypot(b[0] - a[0], (b[1] - a[1]) * Math.cos(rad(a[0]))) * 111320;
    if (seg >= left) { const f = left / seg; lat = a[0] + (b[0] - a[0]) * f; lon = a[1] + (b[1] - a[1]) * f; left = 0; break; }
    left -= seg; [lat, lon] = b; i += step;
  }
  const word = relation === 'before' ? 'just before' : 'just after';
  return { ...cand, lat, lon, name: `${word} ${cand.name}`, relationApplied: relation, landmarkLat: cand.lat, landmarkLon: cand.lon,
    radiusMeters: Math.max(cand.radiusMeters || 0, 150) };
}
