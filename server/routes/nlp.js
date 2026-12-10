import { chooseClarification } from '../clarify.js';
import { brandOf } from '../brands.js';
import { parseWithOptionalLlm } from '../llmParser.js';
import { parseTranscript } from '../parser.js';
import { resolveLocation } from '../resolver.js';
import { LANDMARK_SOURCE } from '../dataLoader.js';
import { audit, bus } from '../events.js';
import { getCorridor } from '../corridors.js';
import { locate, placeCandidate, placeOrder, preferNamedPlace } from '../locator.js';
import { isDontKnow, matchDirection, matchRelation, shiftAlongRoad, MAX_QUESTIONS, nextCallQuestion, preferCarriageway, unconfirmedDetails, withDontKnow } from '../callQuestions.js';
import { predictAccidentLocation } from '../conversationalDispatcher.js';

/**
 * Scores how "location-like" a parse is, to pick the best ASR alternative.
 */
export function parseScore(p) {
  let score = 0;
  for (const lm of p.landmarks || []) {
    score += 3;
    if (lm.ordinal) score += 1;
    if (lm.relation) score += 1;
  }
  if (p.direction) score += 1;
  return score;
}

/**
 * Given ASR n-best alternatives, returns the transcript whose parse is richest.
 */
export function pickBestTranscript(texts, lang, customLandmarks = []) {
  let best = { text: texts[0] || '', score: -1 };
  for (const t of texts) {
    if (typeof t !== 'string' || !t.trim()) continue;
    const score = parseScore(parseTranscript(t, lang, customLandmarks));
    if (score > best.score) best = { text: t, score };
  }
  return best.text;
}

/**
 * POST /api/parse
 * Body: { text, lang, alternatives? }
 */
export function createParseHandler(dataset) {
  return async (req, res) => {
    const { lang, alternatives } = req.body || {};
    let { text } = req.body || {};
    if (Array.isArray(alternatives) && alternatives.length > 1) {
      text = pickBestTranscript([text, ...alternatives], lang, dataset.customLandmarks || []);
    }
    if (typeof text !== 'string') {
      return res.status(400).json({ error: 'Request body must include string field "text".' });
    }
    const { parsed } = await parseWithOptionalLlm(text, lang, {
      customLandmarks: dataset.customLandmarks || [],
    });
    return res.status(200).json({ ...parsed, transcript: text });
  };
}

function buildIncidentContextResponse(parsed, resolution, clarification, history = []) {
  const base = parsed?.incidentContext || {
    originalTranscript: '',
    normalizedTranscript: '',
    references: parsed?.landmarks || [],
    categories: [...new Set((parsed?.landmarks || []).map((l) => l.type))],
    ordinals: [],
    relationships: [],
    betweenPairs: [],
    direction: parsed?.direction || null,
    softClues: parsed?.soft || [],
    urgent: Boolean(parsed?.urgent),
  };

  return {
    ...base,
    supportingLandmarks: resolution.supportingReferences || [],
    candidates: (resolution.candidates || []).map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      relevanceClass: c.relevanceClass,
      matchScore: c.matchScore,
    })),
    evidenceUsed: (resolution.candidates?.[0]?.matchedClues || []),
    unresolvedAmbiguities: clarification?.needed
      ? [{ id: clarification.id, question: clarification.question }]
      : [],
    clarificationHistory: history,
  };
}

/**
 * Records one answer to a question. "I don't know" is remembered as unknown (never guessed);
 * the question is not asked again either way.
 */
export function mergeAnswer(answers = {}, history = [], questionId, answer) {
  const merged = {
    ...answers,
    askedIds: [...new Set(Array.isArray(answers?.askedIds) ? answers.askedIds : [])],
    unknown: [...new Set(Array.isArray(answers?.unknown) ? answers.unknown : [])],
  };
  const hist = Array.isArray(history) ? [...history] : [];
  if (!questionId || answer === undefined || answer === null) return { answers: merged, history: hist };
  const a = String(answer);
  merged.askedIds = [...new Set([...merged.askedIds, questionId])];
  hist.push({ questionId, answer: a, at: Date.now() });
  if (isDontKnow(a)) {
    merged.unknown = [...new Set([...merged.unknown, questionId])];
    return { answers: merged, history: hist };
  }
  if (questionId === 'direction' || questionId === 'travel_direction') merged.direction = a;
  else if (questionId === 'nearby_landmark') merged.nearbyType = a;
  else if (questionId === 'pump_brand') {
    const b = brandOf(a);
    if (b) merged.pumpBrand = b;
  } else if (questionId === 'incident_relation') {
    const r = matchRelation(a);
    if (r) merged.relation = r;
    else merged.extraText = merged.extraText ? `${merged.extraText}, ${a}` : a;
  } else if (questionId === 'caller_side') {
    merged.roadSide = /opposite|other|across|avatali|saamne|doosri|aache|ethir|எதிர்|ಆಚೆ|అవతలి|सामने/i.test(a) ? 'opposite' : 'same';
  } else if (questionId === 'same_place') {
    merged.samePlace = /different|elsewhere|other|another|far|dusri|doosri|alag|vere|bere|veru|vera/i.test(a)
      ? 'elsewhere'
      : /where i am|same|here|yahi|yahin|ikkade|ikkada|illi|inge|ide/i.test(a) ? 'same' : a;
  } else {
    merged.extraText = merged.extraText ? `${merged.extraText}, ${a}` : a;
  }
  return { answers: merged, history: hist };
}

/**
 * One resolve for /api/resolve and /api/clarify: corridor landmarks, named places anywhere in
 * the city, the anchor estimate, then the call-level questions (any place, any road).
 */
export async function resolveCall(defaultDataset, body = {}) {
  const {
    parsed: rawParsed, text, lang, phoneLocation = null, corridorId = null,
  } = body;
  const answers = body.answers || {};
  const history = Array.isArray(body.clarificationHistory) ? body.clarificationHistory : [];

  let dataset = getCorridor(corridorId) || defaultDataset;
  let parsed = rawParsed;
  if (!parsed && typeof text === 'string') {
    parsed = parseTranscript(text, lang, dataset.customLandmarks || []);
  }
  if (!parsed || !Array.isArray(parsed.landmarks)) {
    return { status: 400, body: { error: 'Request body must include "parsed" (with landmarks array) or "text".' } };
  }

  // Phase 4: which corridor, and is there a named place? (geocoder)
  let locateText = typeof text === 'string' ? text : '';
  // noLlm: the phone's read-back wants the same answer every time (the LLM rewrite varies run to run).
  if (locateText && !body.noLlm && (process.env.GROQ_API_KEY || process.env.LLM_API_KEY)) {
    const pred = await predictAccidentLocation(locateText).catch(() => null);
    // Keep where the caller is: it picks the right branch/toll near them and fills "Caller was at".
    if (pred?.accidentQuery) {
      const you = pred.callerQuery && pred.callerQuery !== 'null' ? `I am at ${pred.callerQuery}. ` : '';
      locateText = `${you}There is an accident near ${pred.accidentQuery}.${pred.direction ? ` ${pred.direction}.` : ''}`;
    }
  }
  const loc = await locate({
    text: locateText, lang, parsed, answers, phoneLocation, corridorId,
  });
  if (loc.route.corridor && loc.route.corridor.id !== dataset.id) {
    dataset = getCorridor(loc.route.corridor.id);
    parsed = loc.parsed; // re-parsed with this corridor's direction words
  }
  const ans = { ...answers };
  const dirLabel = matchDirection(ans.direction, dataset.road);
  if (dirLabel) ans.direction = dirLabel;
  if (dirLabel && !parsed.direction) parsed = { ...parsed, direction: dirLabel };
  const transcript = `${typeof text === 'string' && text ? text : parsed?.incidentContext?.originalTranscript || ''}${ans.extraText ? ` ${ans.extraText}` : ''}`;

  /** Common ending: carriageway choice, "I don't know" on every question, call-level questions. */
  const finish = (payload, road) => {
    const direction = payload.parsed?.direction || ans.direction;
    let candidates = preferCarriageway(payload.candidates || [], road, direction);
    // "Just before the toll gate": move the top pin along the road, against or with the traffic.
    if (ans.relation && candidates[0] && road) {
      const label = matchDirection(direction, road) || direction;
      candidates = [shiftAlongRoad(candidates[0], road, label, ans.relation), ...candidates.slice(1)];
    }
    let clar = payload.clarification ? withDontKnow(payload.clarification) : null;
    if (clar?.needed && history.length >= MAX_QUESTIONS && candidates.length) {
      clar = { needed: false, exhausted: true, question: null, message: 'Enough questions asked: read back the best match.' };
    }
    if (!clar?.needed && !clar?.exhausted) {
      clar = nextCallQuestion({
        text: transcript, parsed: payload.parsed, candidates, callerPlace: loc.callerPlace,
        road, answers: ans, history, lang: lang || payload.parsed?.lang || 'en-IN', placeQuery: loc.route?.placeQuery || null,
      }) || clar;
    }
    return {
      status: 200,
      body: {
        ...payload,
        candidates,
        clarification: clar,
        answers: ans,
        clarificationHistory: history,
        unconfirmed: unconfirmedDetails(ans, payload.parsed),
        callerPlace: loc.callerPlace,
        places: loc.places,
      },
    };
  };
  const roadOf = (route) => (route?.corridor ? getCorridor(route.corridor.id)?.road || dataset.road : null);

  // "Just before the toll plaza, towards Bengaluru": the estimate leads, the caller's
  // named place ("near Wipro Gate") follows as context.
  if (loc.route.mode === 'anchor_offset') {
    const empty = { candidates: [], supportingReferences: [] };
    return finish({
      parsed: loc.parsed || parsed,
      candidates: loc.candidates,
      supportingReferences: [],
      directionsEvaluated: [],
      insufficientEvidence: false,
      insufficientReason: null,
      clarification: null,
      incidentContext: buildIncidentContextResponse(loc.parsed || parsed, empty, null, history),
      route: loc.route,
    }, roadOf(loc.route));
  }

  const resolution = resolveLocation({ parsed, dataset, answers: ans, phoneLocation });
  const clarification = chooseClarification({
    labels: dataset.road,
    parsed,
    candidates: resolution.candidates,
    projectedLandmarks: resolution.projectedLandmarks,
    contextualLandmarks: resolution.contextualLandmarks,
    answers: ans,
    clarificationHistory: history,
    insufficientEvidence: resolution.insufficientEvidence,
    pumpBrands: resolution.pumpBrands,
  });
  const incidentContext = buildIncidentContextResponse(parsed, resolution, clarification, history);

  // Named places: offered after corridor candidates, or instead of them when the corridor
  // has nothing (a dispatcher still confirms; nothing is pinned automatically).
  const allPlaceCands = loc.places.map(placeCandidate).sort(placeOrder(dataset.id));
  const placeCands = allPlaceCands.filter((pc) => !resolution.candidates.some((c) => c.name === pc.name));
  // An exact named place on this road ("Kengeri Ganesha Temple") leads.
  const named = preferNamedPlace(parsed, resolution.candidates, allPlaceCands, dataset.id);
  if (named) {
    return finish({
      parsed,
      candidates: named,
      supportingReferences: resolution.supportingReferences,
      directionsEvaluated: resolution.directionsEvaluated,
      insufficientEvidence: false,
      insufficientReason: null,
      clarification: null,
      incidentContext: buildIncidentContextResponse(parsed, resolution, null, history),
      route: { ...loc.route, mode: 'named' },
    }, dataset.road);
  }
  const corridorEmpty = resolution.insufficientEvidence || !resolution.candidates.length;
  const usePlaces = placeCands.length > 0 && (corridorEmpty || loc.route.mode === 'named');

  const outCandidates = usePlaces ? placeCands : [...resolution.candidates, ...placeCands];
  if (!outCandidates.length) {
    // No caller words in the log (privacy): only what kind of description failed.
    console.warn(`[thikana-locate] no location found · corridor=${loc.route.corridor?.id || 'none'} mode=${loc.route.mode} landmarks=${(parsed.landmarks || []).map((l) => l.type).join(',') || '-'} words=${String(text || parsed?.incidentContext?.originalTranscript || '').split(/\s+/).filter(Boolean).length}`);
  }
  const route = { ...loc.route, corridor: loc.route.corridor || (usePlaces ? null : { id: dataset.id, name: dataset.name, method: 'default' }) };
  return finish({
    parsed,
    candidates: outCandidates,
    supportingReferences: resolution.supportingReferences,
    directionsEvaluated: resolution.directionsEvaluated,
    insufficientEvidence: usePlaces ? false : resolution.insufficientEvidence,
    insufficientReason: usePlaces ? null : resolution.insufficientReason,
    clarification: usePlaces ? null : clarification,
    incidentContext,
    route,
  }, route.corridor ? roadOf(route) : null);
}

/**
 * POST /api/resolve
 * Body: { parsed, text?, lang?, answers?, phoneLocation?, clarificationHistory?, corridorId? }
 */
export function createResolveHandler(defaultDataset) {
  return async (req, res) => {
    const out = await resolveCall(defaultDataset, req.body || {});
    return res.status(out.status).json(out.body);
  };
}

/**
 * POST /api/clarify
 * Body: { parsed?, text?, lang?, answers?, questionId?, answer?, phoneLocation?, clarificationHistory?, corridorId? }
 * Records the answer, then resolves the whole call again (same path as /api/resolve).
 */
export function createClarifyHandler(defaultDataset) {
  return async (req, res) => {
    const body = req.body || {};
    const { answers, history } = mergeAnswer(body.answers || {}, body.clarificationHistory || [], body.questionId, body.answer);
    const out = await resolveCall(defaultDataset, { ...body, answers, clarificationHistory: history });
    return res.status(out.status).json(out.body);
  };
}

/**
 * POST /api/custom-landmarks
 * Stores a dispatcher-named pin in server memory for the current session only.
 * Tagged with dataSource: 'dispatcher' so the UI can warn that it is not
 * persisted and is not from a verified geographical dataset.
 */
export function createCustomLandmarkHandler(dataset) {
  return (req, res) => {
    const { name, lat, lon } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Landmark name is required.' });
    }
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: 'Valid numeric lat and lon are required.' });
    }

    if (!Array.isArray(dataset.customLandmarks)) {
      dataset.customLandmarks = [];
    }

    const saved = {
      id: `custom-${Date.now()}-${dataset.customLandmarks.length + 1}`,
      type: 'custom',
      name: name.trim(),
      lat,
      lon,
      dataSource: LANDMARK_SOURCE.DISPATCHER,  // session-only; not from OSM or verified data
    };
    dataset.customLandmarks.push(saved);
    bus.emit('customLandmark', saved);
    audit('landmark.custom_created', {
      entity: 'landmark', entityId: saved.id, actor: req.user?.name || 'dispatcher',
      data: { name: saved.name, lat, lon },
    });

    return res.status(201).json({
      saved,
      customLandmarks: dataset.customLandmarks,
    });
  };
}
