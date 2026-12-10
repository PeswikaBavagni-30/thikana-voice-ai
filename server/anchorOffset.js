/**
 * "Just before the toll plaza, towards Bengaluru": a spot defined by a named anchor on the
 * corridor, a before/after relation and a travel direction.
 *
 * The anchor is a real corridor landmark. The candidate is an estimate offset from it along
 * the road, upstream ("before") or downstream ("after") for traffic heading in the stated
 * direction. It is a search area with a radius, never an exact incident spot, and still
 * needs dispatcher confirmation.
 */
import { distanceMeters } from './resolver.js';

// Anchor words a caller uses for a corridor landmark that may not be named in full.
const ANCHOR_KINDS = [
  { re: /\btoll\s*(plaza|gate|booth|naka|both)?\b|\btoll\b/i, match: /toll/i, label: 'toll plaza' },
  { re: /\bflyover\b/i, match: /flyover/i, label: 'flyover' },
  { re: /\bsignal\b/i, match: /signal/i, label: 'signal' },
];

const RELATION_RE =
  /\b(just|right|a\s+little|little|slightly|shortly)?\s*(before|after|ahead\s+of|short\s+of|past|beyond|crossing)\s+(?:the\s+)?([\p{L}\p{N}' ]{3,40}?)(?=\s*(?:[,.!?;]|\btowards?\b|\bon\b|\bin\b|\bnear\b|$))/iu;

const OPPOSITE_RE = /\b(opposite\s+(side|carriageway|lane|direction)|other\s+side|across\s+the\s+(road|highway))\b/i;

// Indian languages put the relation AFTER the landmark: "<landmark> (se) (thoda) pehle".
const BEFORE_WORDS = 'pehle|pahle|se pehle|munche|munchе|mundu|munnadi|munnaadi|kante mundu|ki mundu|ఎదురుగా|ముందు|पहले|ಮುಂಚೆ|ಮುಂದೆ|முன்னாடி|முன்பு';
const AFTER_WORDS = 'baad|ke baad|aage|tarvata|taruvata|nantara|aamele|thaandi|taandi|tharuvaatha|बाद|తర్వాత|ನಂತರ|தாண்டி|பிறகு';
const POST_RE = new RegExp(
  String.raw`([\p{L}\p{N}' ]{3,40}?)\s+(?:se\s+|ki\s+|ke\s+|kante\s+)?(thoda\s+|zara\s+|konjam\s+|swalpa\s+|just\s+)?(${BEFORE_WORDS}|${AFTER_WORDS})(?=[\s,.!?;]|$)`,
  'iu',
);
const BEFORE_SET = new RegExp(`^(${BEFORE_WORDS})$`, 'iu');

function parsePostposition(t) {
  const m = t.match(POST_RE);
  if (!m) return null;
  // Keep only the last few words before the relation: the landmark itself ("toll plaza").
  const phrase = m[1].trim().split(/\s+/).slice(-3).join(' ');
  return {
    relation: BEFORE_SET.test(m[3].trim()) ? 'before' : 'after',
    close: Boolean(m[2]) || /toll/i.test(phrase),
    phrase,
    oppositeSide: OPPOSITE_RE.test(t) || /(doosri|dusri|other)\s+(side|taraf)|saamne\s+wali|opposite/i.test(t),
    text: m[0].trim(),
  };
}

/** Parses the relation clause, or null. */
export function parseAnchorClause(text) {
  const t = String(text || '').replace(/[‘’]/g, "'");
  const m = t.match(RELATION_RE);
  if (!m) return parsePostposition(t);
  const rawRel = m[2].toLowerCase().replace(/\s+/g, ' ');
  const relation = /before|short of/.test(rawRel) ? 'before' : 'after';
  const close = Boolean(m[1]);
  return {
    relation,
    close,
    phrase: m[3].trim(),
    oppositeSide: OPPOSITE_RE.test(t),
    text: m[0].trim(),
  };
}

function nameTokens(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter((w) => w.length >= 3);
}

/** Corridor landmarks the anchor phrase could mean, best first. */
function findAnchors(phrase, corridor, near) {
  const lms = [...(corridor.landmarks || []), ...(corridor.customLandmarks || [])].filter((l) => l.name && !/^unnamed/i.test(l.name));
  const kind = ANCHOR_KINDS.find((k) => k.re.test(phrase));
  let hits;
  if (kind) {
    hits = lms.filter((l) => kind.match.test(l.name));
  } else {
    const q = nameTokens(phrase).filter((w) => !['road', 'gate', 'junction', 'the'].includes(w));
    if (!q.length) return [];
    hits = lms.filter((l) => {
      const w = nameTokens(l.name);
      return q.every((x) => w.some((y) => y === x || (x.length >= 4 && y.startsWith(x))));
    });
  }
  if (near) hits.sort((a, b) => distanceMeters(a, near) - distanceMeters(b, near));
  return hits;
}

/** Nearest point on the polyline: segment index and tangent towards endB. */
function projectOnRoad(pt, points) {
  let best = null;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = { lat: points[i][0], lon: points[i][1] };
    const b = { lat: points[i + 1][0], lon: points[i + 1][1] };
    const kx = Math.cos((a.lat * Math.PI) / 180);
    const ab = [(b.lat - a.lat), (b.lon - a.lon) * kx];
    const ap = [(pt.lat - a.lat), (pt.lon - a.lon) * kx];
    const len2 = ab[0] ** 2 + ab[1] ** 2 || 1e-12;
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / len2));
    const q = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    const d = distanceMeters(q, pt);
    if (!best || d < best.d) best = { i, d, a, b };
  }
  return best;
}

/** Moves a point `m` metres along the unit direction of segment a→b (sign gives the way). */
function offsetAlong(pt, a, b, m) {
  const kx = Math.cos((pt.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * 111320;
  const dx = (b.lon - a.lon) * 111320 * kx;
  const len = Math.hypot(dx, dy) || 1;
  return {
    lat: pt.lat + ((dy / len) * m) / 111320,
    lon: pt.lon + ((dx / len) * m) / (111320 * kx),
  };
}

/**
 * Builds the offset candidate, or null when the clause, anchor or direction is missing.
 *
 * @param {{ text: string, corridor: object, direction: string|null, near?: {lat,lon,name?}|null }} input
 */
export function anchorOffsetCandidate({ text, corridor, direction, near = null }) {
  const clause = parseAnchorClause(text);
  const road = corridor?.road;
  if (!clause || !road?.points?.length || !direction) return null;
  const towardsA = direction === road.endA;
  const towardsB = direction === road.endB;
  if (!towardsA && !towardsB) return null;

  const anchor = findAnchors(clause.phrase, corridor, near)[0];
  if (!anchor) return null;
  const proj = projectOnRoad(anchor, road.points);
  if (!proj) return null;

  const offsetMeters = clause.close ? 150 : 300;
  // Traffic heading to endB meets "before X" upstream of X, i.e. towards endA; and vice versa.
  const sign = (clause.relation === 'before') === towardsB ? -1 : 1;
  const spot = offsetAlong(anchor, proj.a, proj.b, sign * offsetMeters);
  const end = direction.replace(/\s+side$/i, '');
  // Keep the caller's own word: "Silk Board / Bengaluru".
  const said = (String(text).match(/\btowards?\s+(\p{L}+)/iu) || [])[1];
  const city = said && !end.toLowerCase().includes(said.toLowerCase())
    ? `${end} / ${said[0].toUpperCase()}${said.slice(1)}`
    : end;

  const evidence = [
    `Anchor: ${anchor.name} (corridor landmark data), matched from "${clause.phrase}"`,
    `"${clause.text}" → about ${offsetMeters} m ${clause.relation} it`,
    `Direction "${direction}" → carriageway heading to ${city}`,
  ];
  if (clause.oppositeSide) evidence.push('Caller said the incident is on the opposite side: on the other carriageway from the caller');
  if (near?.name) evidence.push(`Caller is near ${near.name} (${Math.round(distanceMeters(near, spot))} m from this estimate)`);

  return {
    id: `offset:${anchor.id || anchor.name}:${clause.relation}:${towardsA ? 'A' : 'B'}`,
    name: `${clause.close ? 'Just ' : ''}${clause.relation} ${anchor.name}`.replace(/^./, (c) => c.toUpperCase()),
    type: 'estimated_spot',
    lat: Math.round(spot.lat * 1e6) / 1e6,
    lon: Math.round(spot.lon * 1e6) / 1e6,
    radiusMeters: clause.close ? 150 : 250,
    relevanceClass: 'anchor_offset',
    corridorId: corridor.id,
    city: corridor.city || null,
    roadName: corridor.name || road.name,
    directionLabel: direction,
    direction: towardsA ? 'reverse' : 'forward',
    carriageway: `${city}-bound`,
    oppositeSide: clause.oppositeSide,
    callerNear: near?.name || null,
    anchorOffset: { anchorName: anchor.name, anchorLat: anchor.lat, anchorLon: anchor.lon, relation: clause.relation, offsetMeters },
    locationContext: { relation: clause.relation, anchor: anchor.name },
    confidence: 0.7,
    matchScore: 0.7,
    evidence,
  };
}
