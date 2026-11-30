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
import { isPrimaryEligible } from './dataLoader.js';
import { parseTranscript } from './parser.js';
import { resolveLocation } from './resolver.js';
import {
  confirmPinPrompt,
  locationNotedLine,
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
    .map((c) => ({ ...c }));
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
function gather(call, prompt) {
  const hints = `petrol pump, petrol bunk, school, temple, mandir, gudi, kovil, ${endHints}haan, nahi, avunu, kaadu`;
  return `<Response><Gather input="speech" language="${call.lang}" speechTimeout="auto" hints="${esc(hints)}" action="/telephony/turn" method="POST">${say(prompt, call.lang)}</Gather><Redirect method="POST">/telephony/turn</Redirect></Response>`;
}

function hangup(call, text) {
  return `<Response>${say(text, call.lang)}<Hangup/></Response>`;
}

function touch(call, patch = {}) {
  Object.assign(call, patch, { updatedAt: Date.now() });
}

function resolveCall(call, dataset) {
  const resolution = resolveLocation({ parsed: call.parsed, dataset, answers: call.answers, phoneLocation: null });
  const clarification = chooseClarification({
    labels: dataset.road,
    parsed: call.parsed,
    candidates: resolution.candidates,
    projectedLandmarks: resolution.projectedLandmarks,
    contextualLandmarks: resolution.contextualLandmarks,
    answers: call.answers,
    clarificationHistory: call.clarificationHistory || [],
    insufficientEvidence: resolution.insufficientEvidence,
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
function handleTurn(call, speech, dataset) {
  call.turns += 1;
  if (speech) call.transcript.push({ who: 'caller', text: speech, at: Date.now() });

  if (call.turns > MAX_TURNS) {
    // Exceeded turn limit — flag for dispatcher review, do not claim dispatch.
    touch(call, { status: 'needs_dispatcher' });
    return hangup(call, locationNotedLine(call.lang));
  }
  if (!speech) return gather(call, line('another', call.lang));

  if (call.step === 'capture') {
    const parsed = parseTranscript(speech, call.lang, dataset.customLandmarks || []);
    if (!parsed.landmarks.length) return gather(call, line('another', call.lang));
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
    const prompt = resolveCall(call, dataset);
    return prompt === null ? hangup(call, locationNotedLine(call.lang)) : gather(call, prompt);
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
    else {
      // Extra landmark / relation / road_side: merge clues into the parse.
      // The resolver merges answers.extraText into the parse itself, so the landmarks are
      // not also appended to call.parsed (that double-counted them).
      const extra = parseTranscript(ans, call.lang, dataset.customLandmarks || []);
      call.urgent = call.urgent || Boolean(extra.urgent);
      call.answers.extraText = call.answers.extraText ? `${call.answers.extraText}, ${ans}` : ans;
    }
    const prompt = resolveCall(call, dataset);
    return prompt === null ? hangup(call, locationNotedLine(call.lang)) : gather(call, prompt);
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
      touch(call, {
        step: 'clarify',
        clarification: { id: 'extra_landmark', question: line('another', call.lang), options: [] },
      });
      return gather(call, line('another', call.lang));
    }
    return gather(call, line('sayYesNo', call.lang));
  }

  return hangup(call, locationNotedLine(call.lang));
}

function newCall(sid, from) {
  const call = {
    id: sid, from: from || 'unknown', lang: 'hi-IN', step: 'capture',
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
  return call;
}

export function registerTelephonyRoutes(app, express, dataset, options = {}) {
  if (typeof options.reviewTimeoutMs === 'number' && options.reviewTimeoutMs > 0) {
    activeReviewTimeoutMs = options.reviewTimeoutMs;
  } else {
    activeReviewTimeoutMs = DISPATCHER_REVIEW_TIMEOUT_MS;
  }
  endHints = [dataset.road?.endA, dataset.road?.endB].filter(Boolean).map((l) => `${l}, `).join('');
  const form = express.urlencoded({ extended: false });
  const xml = (res, body) => res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>${body}`);

  // 1) Incoming call: language menu (DTMF) — or caller just starts talking in Hindi.
  app.post('/telephony/voice', form, (req, res) => {
    const call = newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    xml(res, `<Response><Gather input="dtmf speech" numDigits="1" timeout="5" language="hi-IN" action="/telephony/lang" method="POST">${say(MENU_PROMPT, 'hi-IN')}</Gather><Redirect method="POST">/telephony/lang</Redirect></Response>`);
    touch(call);
  });

  // 2) Language chosen -> greet in that language and listen.
  app.post('/telephony/lang', form, (req, res) => {
    const call = calls.get(req.body.CallSid) || newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    const digit = String(req.body.Digits || '').trim();
    if (MENU[digit]) {
      touch(call, { lang: MENU[digit] });
      return xml(res, gather(call, line('greeting', call.lang)));
    }
    // Spoke instead of pressing a key: treat it as the first landmark description (Hindi).
    if (req.body.SpeechResult) return xml(res, handleTurn(call, req.body.SpeechResult, dataset));
    return xml(res, gather(call, line('greeting', call.lang)));
  });

  // 3) Every subsequent caller utterance.
  app.post('/telephony/turn', form, (req, res) => {
    const call = calls.get(req.body.CallSid) || newCall(req.body.CallSid || `sim-${Date.now()}`, req.body.From);
    xml(res, handleTurn(call, String(req.body.SpeechResult || '').trim(), dataset));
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
    touch(call, {
      status: 'dispatcher_confirmed',
      confirmed: candidate,
      confirmedAt: Date.now(),
      confirmedBy: req.ip || 'dispatcher',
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
