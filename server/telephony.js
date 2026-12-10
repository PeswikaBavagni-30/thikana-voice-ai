/**
 * Phone-call bridge: a real caller dials a number, and the call runs the same
 * voice loop as the browser (greet -> landmarks -> read-back -> clarify -> confirm).
 *
 *   Caller's phone --PSTN--> Twilio / Exotel / Plivo number
 *        --webhook (speech already transcribed by the provider's ASR)--> POST /telephony/*
 *        <-- TwiML: <Say> next prompt + <Gather input="speech"> next answer
 *   Every turn is also published to GET /api/live-calls, which the dispatcher screen polls,
 *   so the dispatcher sees transcript + candidate pins in real time and can take over.
 *
 * Written against Twilio's TwiML (<Gather input="speech">). Exotel/Plivo have
 * equivalent "gather speech" verbs, so only the XML wrapper changes.
 * Needs no keys to boot: the endpoints only do anything when a provider calls them.
 */
import { chooseClarification } from './clarify.js';
import { audit, bus } from './events.js';
import { fetchRecording, deleteRecording, phoneSttMode, verifyTwilio } from './phoneLine.js';
import { sttProviderOrder, transcribeAudio } from './stt.js';
import { brandOf } from './brands.js';
import { allCorridors, detectCorridor, getCorridor } from './corridors.js';
import { extractPlaceQuery } from './geocode.js';
import { locate } from './locator.js';
import { isPrimaryEligible } from './dataLoader.js';
import { parseTranscript } from './parser.js';
import { distanceMeters, resolveLocation } from './resolver.js';
import {
  confirmPinPrompt,
  locationNotedLine,
  dispatcherHandoffLine,
  dispatcherConfirmedLine,
  firstAidLine,
  line,
} from '../client/src/voice/callScript.js';
import {
  classifyYesNo,
  formatReadback,
  matchClarificationSpeech,
} from '../client/src/voice/voiceHelpers.js';

// DTMF menu digit -> language. Odia is browser-only for now (limited phone ASR support).
const MENU = {
  1: 'hi-IN', 2: 'te-IN', 3: 'ta-IN', 4: 'kn-IN', 5: 'ml-IN',
  6: 'mr-IN', 7: 'bn-IN', 8: 'gu-IN', 9: 'pa-IN', 0: 'en-IN',
};
const MENU_PROMPT =
  'Thikana emergency line. Hindi ke liye 1 dabaiye. Telugu 2. Tamil 3. Kannada 4. Malayalam 5. Marathi 6. Bengali 7. Gujarati 8. Punjabi 9. For English press 0. Or just start speaking in Hindi.';
const MAX_TURNS = 8;

/**
 * How long (ms) a call may remain in 'pending_dispatcher' before it is
 * automatically moved to 'dropped' (caller long gone, no dispatcher action).
 * Production deployments should tune this to match shift-handover policy.
 */
export const DISPATCHER_REVIEW_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

/** callSid -> call state. In-memory: a prototype; production would use Redis. */
const calls = new Map();
/** callSid -> timeout handle for the dispatcher-review window. */
const dispatcherTimeouts = new Map();
let activeReviewTimeoutMs = DISPATCHER_REVIEW_TIMEOUT_MS;

/** Returns one call's live state (used by the driver-dispatch module). */
export function getCall(callSid) {
  return calls.get(callSid) || null;
}

export function listLiveCalls() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  return [...calls.values()]
    .filter((c) => c.updatedAt > cutoff)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ callerToken: _secret, ...c }) => ({ ...c }));
}

/**
 * Starts a timeout that moves a call from 'pending_dispatcher' to 'dropped'
 * if no dispatcher action arrives within activeReviewTimeoutMs.
 * A caller disconnecting must not erase a pending location — only time does.
 * Uses .unref() so background timers never block process exit.
 */
function scheduleDispatcherTimeout(callSid, timeoutMs = activeReviewTimeoutMs) {
  cancelDispatcherTimeout(callSid);
  const handle = setTimeout(() => {
    const call = calls.get(callSid);
    if (call && call.status === 'pending_dispatcher') {
      touch(call, { status: 'dropped', dropReason: 'dispatcher_review_timeout' });
    }
    dispatcherTimeouts.delete(callSid);
  }, timeoutMs);
  handle.unref?.();
  dispatcherTimeouts.set(callSid, handle);
}

function cancelDispatcherTimeout(callSid) {
  const h = dispatcherTimeouts.get(callSid);
  if (h !== undefined) {
    clearTimeout(h);
    dispatcherTimeouts.delete(callSid);
  }
}

function esc(t) {
  return String(t).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);
}

function say(text, lang) {
  const voice = process.env.TELEPHONY_VOICE_PREFIX ?? 'Google.';
  const voiceAttr = voice ? ` voice="${voice}${lang}-Standard-A"` : '';
  return `<Say language="${lang}"${voiceAttr}>${esc(text)}</Say>`;
}

let endHints = '';
// Web callers (caller app) get a plain object; phone callers get TwiML.
function gather(call, prompt) {
  if (call.channel === 'web') {
    const c = call.step === 'clarify' ? call.clarification : null;
    return { prompt, end: false, step: call.step, options: c?.options || [] };
  }
  if (phoneSttMode() !== 'twilio' && sttProviderOrder(process.env, call.lang).length) {
    // Our own STT (Whisper/Bhashini): record the turn, /telephony/recording transcribes it.
    // No audio -> Twilio skips the action and falls through to the redirect, which asks again.
    return `<Response>${say(prompt, call.lang)}<Record action="/telephony/recording" method="POST" maxLength="15" timeout="2" playBeep="false" trim="trim-silence"/><Redirect method="POST">/telephony/turn</Redirect></Response>`;
  }
  const hints = `petrol pump, petrol bunk, school, temple, mandir, gudi, kovil, ${endHints}haan, nahi, avunu, kaadu`;
  return `<Response><Gather input="speech" language="${call.lang}" speechTimeout="auto" hints="${esc(hints)}" action="/telephony/turn" method="POST">${say(prompt, call.lang)}</Gather><Redirect method="POST">/telephony/turn</Redirect></Response>`;
}

function hangup(call, text) {
  if (call.channel === 'web') return { prompt: text, end: true, step: 'done', options: [] };
  return `<Response>${say(text, call.lang)}<Hangup/></Response>`;
}

/** Equally strong named-place matches that are really different places (> 1 km apart). */
function distinctPlaces(cands = []) {
  const named = cands.filter((c) => c?.relevanceClass === 'geocoded' && Number.isFinite(c.lat));
  const top = Math.max(...named.map((c) => c.placeScore ?? 0));
  const out = [];
  for (const c of named) {
    if ((c.placeScore ?? 0) < top - 0.01) continue; // a weaker, different name is not "the same place"
    if (out.every((o) => distanceMeters(o, c) > 1000)) out.push(c);
  }
  return out;
}

/**
 * "Saaol Heart Centre (GST Road, Chennai)": tells same names apart by road and city.
 * withEnd adds which end of the road it is nearer ("Hebbal end") for two on one road.
 */
function placeLabel(c, withEnd = false) {
  const dn = String(c.displayName || '');
  let area;
  if (c.corridorId) {
    const road = getCorridor(c.corridorId)?.road;
    let end = null;
    if (withEnd && road?.points?.length > 1) {
      // "3 km from Hebbal": distance from the road's first end tells two same-name places apart.
      const [a, b] = [road.points[0], road.points[road.points.length - 1]];
      const da = distanceMeters(c, { lat: a[0], lon: a[1] });
      const db = distanceMeters(c, { lat: b[0], lon: b[1] });
      const near = String(da <= db ? road.endA : road.endB || '').replace(/\s*side$/i, '');
      const km = Math.max(1, Math.round(Math.min(da, db) / 1000));
      end = near ? `${km} km from ${near}` : null;
    }
    area = [road?.name || dn.split(' · ').pop(), end, c.city].filter(Boolean).join(', ');
  } else {
    area = dn.split(',').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== String(c.name).toLowerCase()).slice(0, 2).join(', ');
  }
  return `${c.name} (${area || `${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}`})`;
}

/**
 * Several real places match the name: ask the caller which one instead of silently picking.
 * Returns the prompt, or null when one place is clearly meant.
 */
function askWhichPlace(call, cands) {
  const distinct = distinctPlaces(cands).slice(0, 3);
  if (distinct.length < 2) return null;
  let options = distinct.map((c) => placeLabel(c));
  if (new Set(options).size < options.length) options = distinct.map((c) => placeLabel(c, true));
  if (new Set(options).size < options.length) return null;
  touch(call, {
    candidates: distinct, insufficientEvidence: false, insufficientReason: null, step: 'clarify',
    clarification: { id: 'which_place', question: `I found ${distinct.length} places with that name. Which one: ${options.join(', or ')}?`, options },
  });
  return call.clarification.question;
}

/** Matches a reply to one of the which_place options (index): option text, then distinctive words, then "first/second". */
function pickPlace(speech, options) {
  const t = String(speech || '').toLowerCase();
  const exact = options.findIndex((o) => t.includes(o.toLowerCase()));
  if (exact >= 0) return exact;
  const words = t.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
  const scores = options.map((o) => words.filter((w) => o.toLowerCase().includes(w)).length);
  const best = Math.max(...scores);
  if (best > 0 && scores.filter((x) => x === best).length === 1) return scores.indexOf(best);
  const ordinal = [/\b(first|pehla|pehli|modati|1st)\b/, /\b(second|doosra|dusra|doosri|rendava|2nd)\b/, /\b(third|teesra|moodava|3rd)\b/]
    .findIndex((re) => re.test(t));
  return ordinal >= 0 && ordinal < options.length ? ordinal : -1;
}

/** Applies a partial update and notifies listeners (used by the web caller channel). */
export function updateCall(call, patch) {
  touch(call, patch);
}

/** Closing line that matches the call's real outcome. */
function closingLine(call) {
  return call.status === 'needs_dispatcher' ? dispatcherHandoffLine(call.lang) : locationNotedLine(call.lang);
}

function touch(call, patch = {}) {
  const prevStatus = call.status;
  Object.assign(call, patch, { updatedAt: Date.now() });
  if (patch.status && patch.status !== prevStatus) {
    audit('call.status', {
      entity: 'call', entityId: call.id, actor: patch.confirmedBy || 'system',
      data: { from: prevStatus, to: patch.status, dropReason: call.dropReason || undefined },
    });
  }
  bus.emit('call', call);
}

/** Restores calls loaded from the store at startup. Pending reviews get a fresh timeout. */
export function hydrateCalls(list = []) {
  calls.clear();
  for (const c of list) {
    if (!c?.id) continue;
    calls.set(c.id, c);
    if (c.status === 'pending_dispatcher') scheduleDispatcherTimeout(c.id);
  }
}

export function resetCalls() {
  for (const id of [...dispatcherTimeouts.keys()]) cancelDispatcherTimeout(id);
  calls.clear();
}

async function resolveCall(call, defaultDataset) {
  // Phase 4: which corridor, and any named place (geocoder)?
  const loc = await locate({
    parsed: call.parsed, lang: call.lang, answers: call.answers,
    phoneLocation: call.phoneLocation || null, corridorId: call.corridorId || null,
  });
  if (loc.route.corridor && !call.corridorId) call.corridorId = loc.route.corridor.id;
  call.route = loc.route;
  const asked = (id) => (call.clarificationHistory || []).filter((h) => h.questionId === id).length;

  // Relative landmarks but no idea which road: ask once or twice, then hand to a human.
  if (loc.route.needsCorridor && !loc.places.length) {
    if (asked('which_corridor') >= 2) {
      touch(call, { step: 'done', status: 'needs_dispatcher', clarification: null });
      return null;
    }
    const options = allCorridors().map((c) => c.city ? `${c.name} (${c.city})` : c.name).slice(0, 6);
    touch(call, { step: 'clarify', clarification: { id: 'which_corridor', question: line('whichRoad', call.lang), options } });
    return line('whichRoad', call.lang);
  }

  // Named place only (no relative landmark): offer the place for the caller to confirm.
  if (loc.route.mode === 'named') {
    const which = askWhichPlace(call, loc.candidates);
    if (which) return which;
    const candidates = loc.candidates.slice(0, 3);
    touch(call, { candidates, supportingReferences: [], insufficientEvidence: false, insufficientReason: null });
    touch(call, { step: 'confirm', clarification: null });
    return confirmPinPrompt(candidates[0], call.lang);
  }

  // "Just before the toll plaza, towards Bengaluru": a named anchor + relation + direction
  // already gives the estimate. The caller's own place ("near Wipro Gate") follows as context.
  if (loc.route.mode === 'anchor_offset') {
    const candidates = loc.candidates.slice(0, 3);
    touch(call, { candidates, supportingReferences: [], insufficientEvidence: false, insufficientReason: null });
    touch(call, { step: 'confirm', clarification: null });
    return confirmPinPrompt(candidates[0], call.lang);
  }

  // "near Chaitanya Hospital" with a landmark word: if that name is in two cities and neither
  // GPS nor a road name settled it, ask which one before resolving on a guessed road.
  if (!['gps', 'named_road', 'chosen'].includes(loc.route.corridor?.method) && !asked('which_place')) {
    const which = askWhichPlace(call, loc.candidates);
    if (which) return which;
  }

  const dataset = getCorridor(call.corridorId) || defaultDataset;
  const parsed = loc.parsed?.landmarks?.length ? loc.parsed : call.parsed;
  const resolution = loc.resolution || resolveLocation({
    parsed, dataset, answers: call.answers, phoneLocation: call.phoneLocation || null,
  });
  const placeCands = loc.candidates.filter((c) => c.relevanceClass === 'geocoded');
  if ((resolution.insufficientEvidence || !resolution.candidates.length) && placeCands.length) {
    // Corridor found nothing, but the caller named a place: offer it (or ask which one).
    const which = askWhichPlace(call, placeCands);
    if (which) return which;
    touch(call, { candidates: placeCands.slice(0, 3), supportingReferences: resolution.supportingReferences || [], insufficientEvidence: false, insufficientReason: null });
    touch(call, { step: 'confirm', clarification: null });
    return confirmPinPrompt(placeCands[0], call.lang);
  }
  const clarification = chooseClarification({
    labels: dataset.road,
    parsed,
    candidates: resolution.candidates,
    projectedLandmarks: resolution.projectedLandmarks,
    contextualLandmarks: resolution.contextualLandmarks,
    answers: call.answers,
    clarificationHistory: call.clarificationHistory || [],
    insufficientEvidence: resolution.insufficientEvidence,
    pumpBrands: resolution.pumpBrands,
  });
  const candidates = resolution.candidates.slice(0, 3);
  touch(call, {
    candidates,
    supportingReferences: resolution.supportingReferences || [],
    insufficientEvidence: Boolean(resolution.insufficientEvidence),
    insufficientReason: resolution.insufficientReason || null,
  });
  const top = candidates[0];
  const eligible = top && isPrimaryEligible(top.relevanceClass);
  const confident = eligible && !resolution.insufficientEvidence && top.confidence >= 0.4;

  if (clarification?.exhausted) {
    // Repeated clarification did not help: hand the call to the dispatcher. Never confirmed.
    touch(call, { step: 'done', status: 'needs_dispatcher', clarification: null });
    return null;
  }
  if (!confident || clarification?.needed) {
    const q = clarification?.needed ? clarification : { id: 'extra_landmark', question: line('another', call.lang) };
    touch(call, {
      step: 'clarify',
      clarification: { id: q.id, question: q.question, options: q.options || [] },
    });
    return q.question;
  }
  touch(call, { step: 'confirm', clarification: null });
  return confirmPinPrompt(top, call.lang);
}

/**
 * Processes one caller utterance through the telephony state machine.
 *
 * State transitions that require DISPATCHER action (not caller voice):
 *   pending_dispatcher → dispatcher_confirmed  (via POST /telephony/dispatcher-confirm)
 *
 * A caller saying "yes" at the confirm step moves the call to 'pending_dispatcher',
 * never to 'confirmed' or any state implying dispatch.
 */
export async function handleTurn(call, speech, dataset) {
  call.turns += 1;
  if (speech) call.transcript.push({ who: 'caller', text: speech, at: Date.now() });

  if (call.turns > MAX_TURNS) {
    // Exceeded turn limit — flag for dispatcher review, do not claim dispatch.
    touch(call, { status: 'needs_dispatcher' });
    return hangup(call, dispatcherHandoffLine(call.lang));
  }
  if (!speech) return gather(call, line('another', call.lang));

  if (call.step === 'capture') {
    const parsed = parseTranscript(speech, call.lang, dataset.customLandmarks || []);
    if (!parsed.landmarks.length) {
      // A named place ("Silk Board", "Forum mall") has no landmark category: look it up directly.
      if (!extractPlaceQuery(speech)) return gather(call, line('another', call.lang));
      touch(call, { parsed, urgent: call.urgent || parsed.urgent });
      const prompt = await resolveCall(call, dataset);
      return prompt === null ? hangup(call, closingLine(call)) : gather(call, prompt);
    }
    touch(call, { parsed, urgent: call.urgent || parsed.urgent, step: 'readback' });
    const aid = parsed.urgent ? firstAidLine(speech, call.lang) : null;
    const prompt = `${aid ? `${aid} ` : ''}${formatReadback(parsed, call.lang)}`;
    return gather(call, prompt);
  }

  if (call.step === 'readback') {
    const yn = classifyYesNo(speech);
    if (yn === 'no') {
      touch(call, { step: 'capture', answers: {}, clarificationHistory: [] });
      return gather(call, line('another', call.lang));
    }
    if (yn !== 'yes') return gather(call, line('sayYesNo', call.lang));
    const prompt = await resolveCall(call, dataset);
    return prompt === null ? hangup(call, closingLine(call)) : gather(call, prompt);
  }

  if (call.step === 'clarify' && call.clarification?.id === 'which_place') {
    const opts = call.clarification.options || [];
    const i = pickPlace(speech, opts);
    if (!Array.isArray(call.clarificationHistory)) call.clarificationHistory = [];
    call.clarificationHistory.push({ questionId: 'which_place', answer: i >= 0 ? opts[i] : speech, at: Date.now() });
    if (i >= 0) {
      const chosen = call.candidates[i];
      if (chosen.corridorId) call.corridorId = chosen.corridorId;
      touch(call, { candidates: [chosen, ...call.candidates.filter((_, j) => j !== i)], step: 'confirm', clarification: null });
      return gather(call, confirmPinPrompt(chosen, call.lang));
    }
    // Not one of the options: the dispatcher sees every match and decides.
    touch(call, { step: 'done', status: 'needs_dispatcher', clarification: null });
    return hangup(call, closingLine(call));
  }

  if (call.step === 'clarify') {
    const ans = matchClarificationSpeech(speech, call.clarification);
    const id = call.clarification?.id;
    if (id) {
      if (!Array.isArray(call.answers.askedIds)) call.answers.askedIds = [];
      if (!call.answers.askedIds.includes(id)) call.answers.askedIds.push(id);
      if (!Array.isArray(call.clarificationHistory)) call.clarificationHistory = [];
      call.clarificationHistory.push({ questionId: id, answer: ans, at: Date.now() });
    }
    if (id === 'direction') call.answers.direction = ans;
    else if (id === 'nearby_landmark') call.answers.nearbyType = ans;
    else if (id === 'pump_brand') {
      // "HP wala", "indian oil hai", or a brand heard in the reply; anything else = don't know.
      const b = brandOf(speech) || brandOf(ans);
      if (b) call.answers.pumpBrand = b;
    }
    else if (id === 'which_corridor') {
      const hit = detectCorridor({ text: ans });
      if (hit.method === 'named_road') call.corridorId = hit.corridor.id;
      else call.answers.extraText = call.answers.extraText ? `${call.answers.extraText}, ${ans}` : ans; // a town: geocode it
    }
    else {
      // Extra landmark / relation / road_side: merge clues into the parse.
      // The resolver merges answers.extraText into the parse itself, so the landmarks are
      // not also appended to call.parsed (that double-counted them).
      const extra = parseTranscript(ans, call.lang, dataset.customLandmarks || []);
      call.urgent = call.urgent || Boolean(extra.urgent);
      call.answers.extraText = call.answers.extraText ? `${call.answers.extraText}, ${ans}` : ans;
    }
    const prompt = await resolveCall(call, dataset);
    return prompt === null ? hangup(call, closingLine(call)) : gather(call, prompt);
  }

  if (call.step === 'confirm') {
    const yn = classifyYesNo(speech);
    if (yn === 'yes') {
      if (!call.candidates?.length || call.insufficientEvidence) {
        touch(call, {
          step: 'clarify',
          clarification: { id: 'extra_landmark', question: line('another', call.lang), options: [] },
        });
        return gather(call, line('another', call.lang));
      }
      // Caller acknowledged the read-back of the top candidate.
      // This is CALLER ACKNOWLEDGEMENT only.
      // The location is now pending dispatcher review — no dispatch claim.
      touch(call, {
        status: 'pending_dispatcher',
        pendingCandidate: call.candidates[0],
        step: 'done',
      });
      scheduleDispatcherTimeout(call.id);
      return hangup(call, locationNotedLine(call.lang));
    }
    if (yn === 'no') {
      // A named place was wrong: offer the next different place with that name (once each).
      const rest = (call.candidates || []).slice(1).filter((c) => c.relevanceClass === 'geocoded' && distanceMeters(c, call.candidates[0]) > 1000);
      call.rejectedPlaces = [...(call.rejectedPlaces || []), call.candidates?.[0]?.id].filter(Boolean);
      const next = rest.find((c) => !call.rejectedPlaces.includes(c.id));
      if (call.candidates?.[0]?.relevanceClass === 'geocoded' && next) {
        touch(call, { candidates: [next, ...call.candidates.filter((c) => c.id !== next.id)] });
        return gather(call, confirmPinPrompt(next, call.lang));
      }
      touch(call, {
        step: 'clarify',
        clarification: { id: 'extra_landmark', question: line('another', call.lang), options: [] },
      });
      return gather(call, line('another', call.lang));
    }
    return gather(call, line('sayYesNo', call.lang));
  }

  return hangup(call, closingLine(call));
}

export function newCall(sid, from, { channel = 'phone', lang = 'hi-IN', phoneLocation = null, callerToken = null } = {}) {
  const call = {
    id: sid, from: from || 'unknown', lang, step: 'capture',
    channel,              // 'phone' (PSTN via provider) | 'web' (caller app)
    phoneLocation,        // caller-shared GPS {lat, lon, accuracy}, only with consent
    partial: '',          // live interim transcript (web caller)
    callerToken,          // secret for the web caller's own status/turn requests; never listed
    // Call lifecycle status values:
    //   active             — call in progress
    //   pending_dispatcher — caller acknowledged location; awaiting dispatcher review
    //   dispatcher_confirmed — dispatcher explicitly confirmed via /telephony/dispatcher-confirm
    //   needs_dispatcher   — exceeded MAX_TURNS; dispatcher must take over
    //   dropped            — caller hung up or review timeout; no dispatcher action taken
    // NOTE: 'dispatcher_confirmed' may ONLY be set by the dispatcher-confirm route.
    //       Caller voice input may NEVER set it.
    status: 'active',
    turns: 0, transcript: [], parsed: null, candidates: [], answers: {}, urgent: false,
    clarification: null,
    clarificationHistory: [],
    supportingReferences: [],
    insufficientEvidence: false,
    insufficientReason: null,
    pendingCandidate: null,  // set when caller acknowledges; awaits dispatcher review
    confirmed: null,         // set only by dispatcher-confirm route
    confirmedAt: null,
    confirmedBy: null,
    dropReason: null,
    startedAt: Date.now(), updatedAt: Date.now(),
  };
  calls.set(sid, call);
  audit('call.created', { entity: 'call', entityId: sid, data: { channel, gps: Boolean(phoneLocation) } });
  bus.emit('call', call);
  return call;
}

export function registerTelephonyRoutes(app, express, dataset, options = {}) {
  if (typeof options.reviewTimeoutMs === 'number' && options.reviewTimeoutMs > 0) {
    activeReviewTimeoutMs = options.reviewTimeoutMs;
  } else {
    activeReviewTimeoutMs = DISPATCHER_REVIEW_TIMEOUT_MS;
  }
  endHints = [dataset.road?.endA, dataset.road?.endB].filter(Boolean).map((l) => `${l}, `).join('');
  // Twilio webhooks: parse the form, then check X-Twilio-Signature (when TWILIO_AUTH_TOKEN is set).
  const form = [express.urlencoded({ extended: false }), verifyTwilio()];
  const xml = (res, body) => res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>${body}`);

  // 1) Incoming call: language menu (DTMF) — or caller just starts talking in Hindi.
  app.post('/telephony/voice', form, (req, res) => {
    const call = newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    xml(res, `<Response><Gather input="dtmf speech" numDigits="1" timeout="5" language="hi-IN" action="/telephony/lang" method="POST">${say(MENU_PROMPT, 'hi-IN')}</Gather><Redirect method="POST">/telephony/lang</Redirect></Response>`);
    touch(call);
  });

  // 2) Language chosen -> greet in that language and listen.
  app.post('/telephony/lang', form, async (req, res) => {
    const call = calls.get(req.body.CallSid) || newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    const digit = String(req.body.Digits || '').trim();
    if (MENU[digit]) {
      touch(call, { lang: MENU[digit] });
      return xml(res, gather(call, line('greeting', call.lang)));
    }
    // Spoke instead of pressing a key: treat it as the first landmark description (Hindi).
    if (req.body.SpeechResult) return xml(res, await handleTurn(call, req.body.SpeechResult, dataset));
    return xml(res, gather(call, line('greeting', call.lang)));
  });

  // 3) Every subsequent caller utterance.
  app.post('/telephony/turn', form, async (req, res) => {
    const call = calls.get(req.body.CallSid) || newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    xml(res, await handleTurn(call, String(req.body.SpeechResult || '').trim(), dataset));
  });

  // 3b) A recorded turn (TELEPHONY_STT=whisper|bhashini|auto): transcribe with our STT, then
  //     delete the recording from Twilio. If STT fails, the caller is simply asked again.
  app.post('/telephony/recording', form, async (req, res) => {
    const call = calls.get(req.body.CallSid) || newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    let text = '';
    try {
      const audio = await fetchRecording(String(req.body.RecordingUrl || ''));
      const forced = phoneSttMode();
      const env = forced === 'auto' ? process.env : { ...process.env, STT_PROVIDER: forced };
      const r = await transcribeAudio(audio, { mime: 'audio/wav', lang: call.lang, env });
      text = r.transcript.trim();
      call.sttProvider = r.provider;
    } catch (e) {
      console.error(`[thikana-phone] turn transcription failed: ${e.message}`);
    } finally {
      deleteRecording(req.body.RecordingSid);
    }
    xml(res, await handleTurn(call, text, dataset));
  });

  // 4) Telephony provider status callback (Twilio CallStatus webhook).
  //    A caller hanging up must NOT erase a pending location awaiting dispatcher review.
  app.post('/telephony/status', form, (req, res) => {
    const call = calls.get(req.body.CallSid);
    if (call && req.body.CallStatus === 'completed') {
      // Only mark dropped if the call never reached pending_dispatcher or confirmed states.
      const preservedStates = ['pending_dispatcher', 'dispatcher_confirmed', 'needs_dispatcher'];
      if (!preservedStates.includes(call.status)) {
        touch(call, { status: 'dropped', dropReason: 'caller_hangup' });
      }
      // If already pending_dispatcher, leave it — the dispatcher can still act on the location.
    }
    res.sendStatus(200);
  });

  // 5) Dispatcher explicitly confirms a pending location.
  //    This is the ONLY route that may transition a call to 'dispatcher_confirmed'.
  //    A caller saying "yes" on the voice turn may never trigger this.
  app.post('/telephony/dispatcher-confirm/:callSid', express.json(), (req, res) => {
    const { callSid } = req.params;
    const { candidateId } = req.body || {};

    const call = calls.get(callSid);
    if (!call) {
      return res.status(404).json({ error: 'Call not found.' });
    }

    if (call.status !== 'pending_dispatcher') {
      return res.status(409).json({
        error: `Cannot confirm call in state '${call.status}'. Expected 'pending_dispatcher'.`,
        currentStatus: call.status,
      });
    }

    if (!candidateId) {
      return res.status(400).json({ error: 'candidateId is required.' });
    }

    const candidate = call.candidates.find((c) => c.id === candidateId);
    if (!candidate) {
      return res.status(400).json({
        error: `Candidate '${candidateId}' not found in this call's resolution.`,
        availableCandidates: (call.candidates || []).map((c) => c.id),
      });
    }

    if (call.confirmedBy) {
      return res.status(409).json({
        error: 'This call has already been confirmed by a dispatcher.',
        confirmedAt: call.confirmedAt,
      });
    }

    cancelDispatcherTimeout(callSid);
    const confirmedBy = req.user?.name || req.ip || 'dispatcher';
    touch(call, {
      status: 'dispatcher_confirmed',
      confirmed: candidate,
      confirmedAt: Date.now(),
      confirmedBy,
    });
    audit('call.confirmed', {
      entity: 'call', entityId: callSid, actor: confirmedBy,
      data: { candidateId: candidate.id, name: candidate.name, lat: candidate.lat, lon: candidate.lon, radiusMeters: candidate.radiusMeters },
    });

    return res.status(200).json({
      status: 'dispatcher_confirmed',
      confirmed: candidate,
      callSid,
    });
  });

  // Dispatcher screen polls this.
  app.get('/api/live-calls', (_req, res) => res.json({ calls: listLiveCalls() }));
}

/** Every call held in memory (analytics), without caller secrets. */
export function listAllCalls() {
  return [...calls.values()].map(({ callerToken: _secret, ...c }) => ({ ...c }));
}
