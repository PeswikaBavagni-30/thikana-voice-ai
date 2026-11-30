import { chooseClarification } from '../clarify.js';
import { parseWithOptionalLlm } from '../llmParser.js';
import { parseTranscript } from '../parser.js';
import { resolveLocation } from '../resolver.js';
import { LANDMARK_SOURCE } from '../dataLoader.js';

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
 * POST /api/resolve
 * Body: { parsed, text?, lang?, answers?, phoneLocation?, clarificationHistory? }
 */
export function createResolveHandler(dataset) {
  return (req, res) => {
    const {
      parsed: rawParsed,
      text,
      lang,
      answers = {},
      phoneLocation = null,
      clarificationHistory = [],
    } = req.body || {};

    let parsed = rawParsed;
    if (!parsed && typeof text === 'string') {
      parsed = parseTranscript(text, lang, dataset.customLandmarks || []);
    }

    if (!parsed || !Array.isArray(parsed.landmarks)) {
      return res.status(400).json({
        error: 'Request body must include "parsed" (with landmarks array) or "text".',
      });
    }

    const resolution = resolveLocation({ parsed, dataset, answers, phoneLocation });
    const clarification = chooseClarification({
      labels: dataset.road,
      parsed,
      candidates: resolution.candidates,
      projectedLandmarks: resolution.projectedLandmarks,
      contextualLandmarks: resolution.contextualLandmarks,
      answers,
      clarificationHistory,
      insufficientEvidence: resolution.insufficientEvidence,
    });

    const incidentContext = buildIncidentContextResponse(
      parsed,
      resolution,
      clarification,
      clarificationHistory
    );

    return res.status(200).json({
      parsed,
      candidates: resolution.candidates,
      supportingReferences: resolution.supportingReferences,
      directionsEvaluated: resolution.directionsEvaluated,
      insufficientEvidence: resolution.insufficientEvidence,
      insufficientReason: resolution.insufficientReason,
      clarification,
      incidentContext,
    });
  };
}

/**
 * POST /api/clarify
 * Body: { parsed?, text?, lang?, answers?, questionId?, answer?, phoneLocation?, clarificationHistory? }
 */
export function createClarifyHandler(dataset) {
  return (req, res) => {
    const {
      parsed: rawParsed,
      text,
      lang,
      answers: existingAnswers = {},
      questionId,
      answer,
      phoneLocation = null,
      clarificationHistory: existingHistory = [],
    } = req.body || {};

    let parsed = rawParsed;
    if (!parsed && typeof text === 'string') {
      parsed = parseTranscript(text, lang, dataset.customLandmarks || []);
    }

    if (!parsed || !Array.isArray(parsed.landmarks)) {
      return res.status(400).json({
        error: 'Request body must include "parsed" (with landmarks array) or "text".',
      });
    }

    const mergedAnswers = { ...existingAnswers };
    const askedIds = new Set(Array.isArray(existingAnswers?.askedIds) ? existingAnswers.askedIds : []);
    const history = Array.isArray(existingHistory) ? [...existingHistory] : [];

    if (questionId && answer !== undefined && answer !== null) {
      askedIds.add(questionId);
      history.push({ questionId, answer: String(answer), at: Date.now() });
      if (questionId === 'direction') {
        mergedAnswers.direction = String(answer);
      } else if (questionId === 'nearby_landmark') {
        mergedAnswers.nearbyType = String(answer);
      } else {
        mergedAnswers.extraText = mergedAnswers.extraText
          ? `${mergedAnswers.extraText}, ${String(answer)}`
          : String(answer);
      }
    }
    mergedAnswers.askedIds = [...askedIds];

    const resolution = resolveLocation({
      parsed,
      dataset,
      answers: mergedAnswers,
      phoneLocation,
    });
    const clarification = chooseClarification({
      labels: dataset.road,
      parsed,
      candidates: resolution.candidates,
      projectedLandmarks: resolution.projectedLandmarks,
      contextualLandmarks: resolution.contextualLandmarks,
      answers: mergedAnswers,
      clarificationHistory: history,
      insufficientEvidence: resolution.insufficientEvidence,
    });

    const incidentContext = buildIncidentContextResponse(
      parsed,
      resolution,
      clarification,
      history
    );

    return res.status(200).json({
      parsed,
      answers: mergedAnswers,
      clarificationHistory: history,
      candidates: resolution.candidates,
      supportingReferences: resolution.supportingReferences,
      directionsEvaluated: resolution.directionsEvaluated,
      insufficientEvidence: resolution.insufficientEvidence,
      insufficientReason: resolution.insufficientReason,
      clarification,
      incidentContext,
    });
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

    return res.status(201).json({
      saved,
      customLandmarks: dataset.customLandmarks,
    });
  };
}
