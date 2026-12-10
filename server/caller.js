/**
 * Caller app channel (/call, opened from a QR code): a person talks to Thikana from their
 * own phone browser. It runs the SAME call state machine as a phone call (telephony.js),
 * so the dispatcher sees it in Incoming calls and must confirm it the same way.
 *
 *   POST /api/caller/start    { lang, location? }            → { callId, token, prompt }
 *   POST /api/caller/turn     { callId, token, text, alternatives?, location? } → { prompt, end, step, options, status }
 *   POST /api/caller/partial  { callId, token, text }          live interim transcript for the dispatcher
 *   POST /api/caller/location { callId, token, location }      caller shares GPS (consent given in the app)
 *   GET  /api/caller/status?callId&token                       status + assigned ambulance (for "help is coming")
 *
 * The token returned by /start is the caller's only credential: it is never listed to
 * dispatchers and only gives access to that one call. Nothing here can confirm a location
 * or dispatch: that stays a dispatcher action.
 */
import crypto from 'node:crypto';
import { getCall, handleTurn, newCall, updateCall } from './telephony.js';
import { jobForCall } from './dispatch.js';
import { line } from '../client/src/voice/callScript.js';
import { isConversationalLlmEnabled, runConversationalTurn } from './conversationalDispatcher.js';

const LANGS = new Set(['hi-IN', 'te-IN', 'ta-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'bn-IN', 'gu-IN', 'pa-IN', 'or-IN', 'en-IN']);
const starts = new Map(); // ip -> { count, resetAt } (stop one client flooding the call queue)

function cleanLocation(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const lat = Number(loc.lat);
  const lon = Number(loc.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const accuracy = Number(loc.accuracy);
  return { lat, lon, accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : null, source: 'caller_gps' };
}

function authCall(body) {
  const call = getCall(String(body?.callId || ''));
  if (!call || call.channel !== 'web' || !call.callerToken) return null;
  const given = Buffer.from(String(body?.token || ''));
  const expected = Buffer.from(call.callerToken);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? call : null;
}

/** Verifies a caller's token for realtime subscriptions. */
export function verifyCaller(callId, token) {
  return Boolean(authCall({ callId, token }));
}

function tooManyStarts(ip) {
  const now = Date.now();
  const s = starts.get(ip);
  if (!s || s.resetAt < now) {
    starts.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  s.count += 1;
  return s.count > 6;
}

/** What a caller may see about their own call. */
function callerView(call) {
  const job = jobForCall(call.id);
  return {
    callId: call.id,
    status: call.status,
    step: call.step,
    lang: call.lang,
    confirmed: call.confirmed ? { name: call.confirmed.name, lat: call.confirmed.lat, lon: call.confirmed.lon } : null,
    job: job ? {
      unitLabel: job.unitLabel, status: job.status, etaSeconds: job.etaSeconds ?? null,
      distanceMeters: job.distanceMeters ?? null, unitLocation: job.unitLocation || null, updatedAt: job.updatedAt,
    } : null,
  };
}

export function registerCallerRoutes(app, dataset) {
  app.post('/api/caller/start', (req, res) => {
    if (tooManyStarts(req.ip || 'unknown')) return res.status(429).json({ error: 'Too many calls from this device. Please wait a minute.' });
    const lang = LANGS.has(req.body?.lang) ? req.body.lang : 'hi-IN';
    const id = `WEB-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const token = crypto.randomBytes(18).toString('base64url');
    newCall(id, 'Caller app', { channel: 'web', lang, phoneLocation: cleanLocation(req.body?.location), callerToken: token });
    return res.status(201).json({ callId: id, token, prompt: line('greeting', lang) });
  });

  app.post('/api/caller/turn', async (req, res) => {
    const call = authCall(req.body);
    if (!call) return res.status(404).json({ error: 'Call not found.' });
    if (call.step === 'done') return res.json({ prompt: '', end: true, step: 'done', options: [], status: call.status });
    const loc = cleanLocation(req.body?.location);
    if (loc) call.phoneLocation = loc;

    let text = String(req.body?.text || '').trim().slice(0, 500);
    // Fall back to the first non-empty ASR alternative when the top transcript is empty.
    if (!text && Array.isArray(req.body?.alternatives)) text = String(req.body.alternatives.find(Boolean) || '').slice(0, 500);
    call.partial = '';
    if (isConversationalLlmEnabled()) {
      try {
        call.conversationHistory = call.conversationHistory || [];
        const resolvedSummary = call.candidates?.[0]?.name
          ? `${call.candidates[0].name}${call.candidates[0].road ? ` on ${call.candidates[0].road}` : ''}`
          : null;
        const llm = await runConversationalTurn({
          history: call.conversationHistory,
          callerText: text,
          resolvedSummary,
          lang: call.lang,
        });
        if (llm?.reply) {
          call.conversationHistory.push({ role: 'caller', text }, { role: 'dispatcher', text: llm.reply });
          if (llm.lang) call.lang = llm.lang;
          const locQuery = [llm.extracted?.accidentLocation, llm.extracted?.direction].filter(Boolean).join(' ');
          const locOut = locQuery ? await handleTurn(call, locQuery, dataset).catch(() => null) : null;
          if (llm.confirmed) {
            call.step = 'done';
            call.status = 'pending_dispatcher';
          }
          updateCall(call.id, {
            conversationHistory: call.conversationHistory,
            lang: call.lang,
            status: call.status,
            step: call.step,
            extracted: llm.extracted || null,
          });
          return res.json({
            prompt: llm.reply,
            end: Boolean(llm.confirmed),
            step: llm.stage || call.step,
            lang: call.lang,
            options: [],
            candidates: locOut?.candidates || call.candidates || [],
            extracted: llm.extracted || null,
            status: call.status,
          });
        }
      } catch (err) {
        console.warn('[thikana-llm] conversational fallback:', err.message);
      }
    }
    const out = await handleTurn(call, text, dataset);
    return res.json({ ...out, status: call.status });
  });

  app.post('/api/caller/partial', (req, res) => {
    const call = authCall(req.body);
    if (!call) return res.status(404).json({ error: 'Call not found.' });
    updateCall(call, { partial: String(req.body?.text || '').slice(0, 300) });
    return res.sendStatus(204);
  });

  app.post('/api/caller/location', (req, res) => {
    const call = authCall(req.body);
    if (!call) return res.status(404).json({ error: 'Call not found.' });
    const loc = cleanLocation(req.body?.location);
    if (!loc) return res.status(400).json({ error: 'Valid lat/lon required.' });
    updateCall(call, { phoneLocation: loc });
    return res.sendStatus(204);
  });

  app.get('/api/caller/status', (req, res) => {
    const call = authCall(req.query);
    if (!call) return res.status(404).json({ error: 'Call not found.' });
    return res.json(callerView(call));
  });
}

export { callerView };
