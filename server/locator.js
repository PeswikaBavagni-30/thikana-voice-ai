/**
 * Location router: decides HOW to locate a caller and on WHICH corridor.
 *
 *   named place      "Silk Board junction"            → geocoder
 *   relative         "2nd petrol pump after toll"     → corridor resolver (Thikana's core)
 *   both             "2nd petrol pump near LIMS"      → geocoder picks the area, resolver narrows
 *   none             nothing usable                   → clarifier asks for a landmark
 *
 * Corridor: caller GPS → road name spoken → geocoded place near a corridor → only corridor →
 * unknown (ask "which highway / town?", or the dispatcher picks).
 * Never invents a pin: geocoded places are landmark references with an uncertainty radius
 * and still go through dispatcher confirmation.
 */
import { defaultCorridor, detectCorridor, distanceToCorridor, getCorridor, listCorridors, nearestCorridor, useCorridor } from './corridors.js';
import { extractPlaceQueries, extractPlaceQuery, geocode } from './geocode.js';
import { matchDirection } from './callQuestions.js';
import { parseTranscript } from './parser.js';
import { resolveLocation } from './resolver.js';
import { anchorOffsetCandidate } from './anchorOffset.js';

/** Converts a geocoded place into a resolver-style candidate the dispatcher can confirm. */
export function placeCandidate(p) {
  return {
    id: p.id,
    name: p.name,
    type: p.type || 'named_place',
    lat: p.lat,
    lon: p.lon,
    radiusMeters: p.radiusMeters,
    relevanceClass: 'geocoded',
    dataSource: p.source,
    displayName: p.displayName,
    corridorId: p.corridorId || null,
    roadName: p.corridorId ? getCorridor(p.corridorId)?.name || null : null,
    city: p.corridorId ? getCorridor(p.corridorId)?.city || null : null,
    placeScore: p.score ?? null,
    confidence: ['local', 'gazetteer'].includes(p.source) ? 0.6 : 0.45,
    matchScore: ['local', 'gazetteer'].includes(p.source) ? 0.6 : 0.45,
    evidence: [`Named place "${p.name}" from ${p.source === 'local' ? 'corridor landmark data' : 'OpenStreetMap geocoder'}`],
  };
}

/**
 * "near Kengeri Ganesha Temple": the caller named ONE exact place on this road. The word
 * "temple" also makes a relative clue, but the named place is the better answer: put it first.
 * Not for ordinals or chains ("2nd temple after the school"): those stay with the resolver.
 */
export function preferNamedPlace(parsed, corridorCands, placeCands, corridorId) {
  const lms = parsed?.landmarks || [];
  const simple = lms.length <= 1 && !lms.some((l) => l.ordinal || ['after', 'before', 'between'].includes(l.relation));
  // On this road: listed under it, or within 500 m of it (a place by two roads is listed once).
  const onRoad = (p) => !corridorId || p.corridorId === corridorId || distanceToCorridor(getCorridor(corridorId), p) < 500;
  const exact = placeCands.find((p) => (p.placeScore ?? 0) >= 0.95 && onRoad(p));
  if (!simple || !exact) return null;
  // Directions must use the road this call is on, even if the place was listed under its neighbour.
  const road = corridorId ? getCorridor(corridorId) : null;
  const lead = road ? { ...exact, corridorId: road.id, roadName: road.name, city: road.city || exact.city } : exact;
  return [lead, ...corridorCands.filter((c) => c.name !== exact.name), ...placeCands.filter((p) => p !== exact && !corridorCands.some((c) => c.name === p.name))];
}

/**
 * Order for named places: a clearly better name match first ("Electronic City Toll Gate" = the toll
 * booth, not "Depot No 19 Gate"); among near-equal matches, places on the call's road first.
 */
export function placeOrder(corridorId) {
  return (a, b) => {
    const s = (x) => x.placeScore ?? x.score ?? 0;
    const d = s(b) - s(a);
    if (Math.abs(d) > 0.03) return d;
    return (b.corridorId === corridorId) - (a.corridorId === corridorId) || d;
  };
}

function routeMode(parsed, places) {
  const relative = (parsed?.landmarks || []).length > 0;
  const named = places.length > 0;
  if (relative && named) return 'both';
  if (relative) return 'relative';
  if (named) return 'named';
  return 'none';
}

/**
 * @param {{ text?: string, lang?: string, parsed?: object, answers?: object,
 *           phoneLocation?: {lat,lon}|null, corridorId?: string|null }} input
 */
const FAR_FROM_ROAD_M = 15000;

export async function locate({ text = '', lang = 'hi-IN', parsed = null, answers = {}, phoneLocation = null, corridorId = null } = {}) {
  const transcript = text || parsed?.incidentContext?.originalTranscript || '';
  const extra = answers?.extraText ? ` ${answers.extraText}` : '';
  const placeQuery = extractPlaceQuery(`${transcript}${extra}`);
  // "I'm a guard at M5 Mall … accident near the toll gate": where the CALLER is, shown apart.
  const callerQuery = extractPlaceQueries(`${transcript}${extra}`).caller;
  const callerHit = callerQuery && callerQuery !== placeQuery ? (await geocode(callerQuery, { focus: phoneLocation }))[0] : null;
  // The caller can see the incident: a chain name ("Kalamandir") means the branch near the caller.
  const focus = phoneLocation || (callerHit ? { lat: callerHit.lat, lon: callerHit.lon } : null);
  const places = placeQuery ? await geocode(placeQuery, { focus }) : [];
  const callerPlace = callerHit ? { ...placeCandidate(callerHit), role: 'caller_position', query: callerQuery } : null;

  let detected = corridorId
    ? { corridor: getCorridor(corridorId), method: 'chosen', detail: 'chosen by dispatcher' }
    : detectCorridor({ gps: phoneLocation, text: `${transcript}${extra}`, places });
  // A word like "flyover" or "Indian Oil" can pick a road in another city. When the named
  // place the caller gave is far from that road, use the road near the place instead.
  if (detected.corridor && places[0] && !['chosen', 'gps'].includes(detected.method)
      && places.every((pl) => distanceToCorridor(detected.corridor, pl) > FAR_FROM_ROAD_M)) {
    const near = nearestCorridor(places[0]);
    detected = near
      ? { corridor: near.corridor, method: 'place', detail: `${places[0].name} is ${near.distance} m from ${near.corridor.name}` }
      : { corridor: null, method: 'none', detail: `${places[0].name} is not near a mapped road` };
  }
  const corridor = detected.corridor;

  // Re-parse with this corridor's direction words ("Bengaluru side" vs "Silk Board side").
  // Only re-parse when the corridor differs from the one the parse was made for (or no parse yet).
  let p = parsed;
  if (corridor) {
    useCorridor(corridor);
    const otherCorridor = corridor.id !== defaultCorridor()?.id;
    if (transcript && (!p || otherCorridor)) p = parseTranscript(transcript, lang, corridor.customLandmarks || []);
    if (otherCorridor) useCorridor(defaultCorridor()); // leave the parser on the default corridor
  }
  if (!p && transcript) p = parseTranscript(transcript, lang, []); // no corridor yet: still learn what was said
  p = p || { landmarks: [], direction: null, soft: [], urgent: false };
  // The caller answered the direction question ("towards Hosur"): use it like a spoken direction.
  if (corridor && !p.direction && answers?.direction) {
    const label = matchDirection(answers.direction, corridor.road);
    if (label) p = { ...p, direction: label };
  }

  // Off every corridor: relative words cannot be applied, so the named place leads.
  const mode = !corridor && places.length ? 'named' : routeMode(p, places);
  let resolution = null;
  if (corridor && p.landmarks.length) {
    resolution = resolveLocation({ parsed: p, dataset: corridor, answers, phoneLocation });
  }

  // "Just before the toll plaza, towards Bengaluru": anchor + relation + direction on this corridor.
  // The caller's named place ("near Wipro Gate") is context, not the incident spot.
  const nearPlace = places.find((pl) => !corridor || pl.corridorId === corridor.id) || null;
  const offsetCand = corridor
    ? anchorOffsetCandidate({ text: `${transcript}${extra}`, corridor, direction: p.direction, near: nearPlace })
    : null;

  // Named places become confirmable candidates. In "both" mode the corridor result leads.
  // Places on the road the call is on come first ("Uppal 'X' Roads" before another road's "…to Uppal").
  const placeCands = places.map(placeCandidate).sort(placeOrder(corridor?.id));
  const corridorCands = resolution?.insufficientEvidence ? [] : resolution?.candidates || [];
  let candidates = preferNamedPlace(p, corridorCands, placeCands, corridor?.id)
    || (mode === 'named' || (mode === 'both' && !corridorCands.length)
      ? placeCands
      : [...corridorCands, ...placeCands.filter((pc) => !corridorCands.some((c) => c.name === pc.name))]);
  if (offsetCand) {
    candidates = [offsetCand, ...candidates.map((c) => (c.relevanceClass === 'geocoded' ? { ...c, role: 'caller_position' } : c))];
  }

  // The named place is in another city than the road (a road-end word like "towards Bengaluru"
  // picked a far road): that road's directions do not apply. Use the road near the place, if any.
  let routeCorridor = corridor;
  let routeDetected = detected;
  const top = candidates[0];
  if (corridor && top?.relevanceClass === 'geocoded' && distanceToCorridor(corridor, top) > FAR_FROM_ROAD_M) {
    const near = nearestCorridor(top);
    routeCorridor = near?.corridor || null;
    routeDetected = near ? { method: 'place', detail: `${top.name} is ${near.distance} m from ${near.corridor.name}` } : detected;
    if (!near) p = { ...p, direction: null };
  }

  return {
    parsed: p,
    route: {
      mode: offsetCand ? 'anchor_offset' : mode,
      placeQuery,
      callerQuery: callerPlace ? callerQuery : null,
      corridor: routeCorridor ? { id: routeCorridor.id, name: routeCorridor.name, city: routeCorridor.city, method: routeDetected.method, detail: routeDetected.detail } : null,
      needsCorridor: !corridor && p.landmarks.length > 0,
    },
    places,
    callerPlace,
    resolution,
    candidates,
    corridors: routeCorridor ? undefined : listCorridors(),
  };
}
