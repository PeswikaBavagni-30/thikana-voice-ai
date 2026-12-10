/**
 * Real phone line (Phase 7), built for a Twilio free-trial account. No SDK: plain REST + HMAC.
 *
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER   from console.twilio.com
 *   PUBLIC_URL                                                   https tunnel/host Twilio can reach
 *
 * What it adds on top of the existing /telephony/* TwiML flow (telephony.js):
 *   - signature check: every /telephony/* webhook must carry a valid X-Twilio-Signature
 *     (on when TWILIO_AUTH_TOKEN is set; TWILIO_VALIDATE=false turns it off for local tests)
 *   - "Ring my phone": Thikana calls a phone (trial accounts may only call numbers verified in
 *     the Twilio console), and the call runs the normal emergency-line flow
 *   - setup: points the Twilio number's Voice + status webhooks at PUBLIC_URL in one click
 *   - phone audio through Whisper/Bhashini (TELEPHONY_STT=whisper|bhashini): the caller's turn is
 *     recorded, fetched from Twilio, transcribed by our STT, then deleted from Twilio
 *
 * Twilio trial notes: incoming calls hear a short trial message and must press a key first;
 * outgoing calls only reach verified numbers. Never presented as a connection to 112.
 */
import crypto from 'node:crypto';

const API = (env) => String(env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');

export function twilioConfigured(env = process.env) {
  return Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_PHONE_NUMBER);
}

export function publicUrl(env = process.env) {
  return String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null;
}

/** 'twilio' (Twilio's own speech recognition) or 'whisper' / 'bhashini' / 'auto' (ours). */
export function phoneSttMode(env = process.env) {
  const m = String(env.TELEPHONY_STT || 'twilio').toLowerCase();
  return ['twilio', 'whisper', 'bhashini', 'auto'].includes(m) ? m : 'twilio';
}

function auth(env) {
  return `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`;
}

async function twilio(env, method, path, params = null) {
  const res = await fetch(`${API(env)}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}${path}`, {
    method,
    headers: { Authorization: auth(env), ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    body: params ? new URLSearchParams(params).toString() : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const body = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) {
    // Twilio error 21219/21608: trial accounts can only call verified numbers.
    const trial = [21219, 21608].includes(body.code);
    throw Object.assign(new Error(trial
      ? 'Twilio trial accounts can only call numbers verified in the Twilio console (Phone Numbers → Verified Caller IDs).'
      : body.message || `Twilio HTTP ${res.status}`), { status: res.status === 401 ? 502 : 400, code: body.code });
  }
  return body;
}

/** Twilio's request signature: base64(HMAC-SHA1(token, url + sorted key+value pairs)). */
export function twilioSignature(token, url, params = {}) {
  const data = Object.keys(params).sort().reduce((s, k) => s + k + params[k], url);
  return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
}

/** Express middleware for /telephony/* webhooks. */
export function verifyTwilio(env = process.env) {
  return (req, res, next) => {
    const token = env.TWILIO_AUTH_TOKEN;
    if (!token || String(env.TWILIO_VALIDATE).toLowerCase() === 'false') return next();
    const base = publicUrl(env) || `${req.protocol}://${req.get('host')}`;
    const expected = twilioSignature(token, base + req.originalUrl, req.body || {});
    const got = String(req.get('X-Twilio-Signature') || '');
    const ok = got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
    if (!ok) return res.status(403).type('text/plain').send('Invalid Twilio signature');
    return next();
  };
}

/** Normalises an Indian or international number to E.164 (+91XXXXXXXXXX). */
export function toE164(raw) {
  const d = String(raw || '').replace(/[^\d+]/g, '');
  if (/^\+\d{10,15}$/.test(d)) return d;
  if (/^0?[6-9]\d{9}$/.test(d)) return `+91${d.slice(-10)}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  return null;
}

/** Thikana rings a phone; when answered the call runs the /telephony/voice flow. */
export async function ringPhone(to, env = process.env) {
  if (!twilioConfigured(env)) throw Object.assign(new Error('Twilio is not set up: add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER to .env.'), { status: 503 });
  const pub = publicUrl(env);
  if (!pub) throw Object.assign(new Error('PUBLIC_URL is not set: Twilio needs an https address to reach this server (start a tunnel).'), { status: 503 });
  const number = toE164(to);
  if (!number) throw Object.assign(new Error('Enter a mobile number like 98765 43210 or +91 98765 43210.'), { status: 400 });
  const call = await twilio(env, 'POST', '/Calls.json', {
    To: number, From: env.TWILIO_PHONE_NUMBER,
    Url: `${pub}/telephony/voice`, Method: 'POST',
    StatusCallback: `${pub}/telephony/status`, StatusCallbackMethod: 'POST', StatusCallbackEvent: 'completed',
  });
  return { sid: call.sid, to: number, status: call.status };
}

/** Points the Twilio number's webhooks at this server. */
export async function configureNumber(env = process.env) {
  if (!twilioConfigured(env)) throw Object.assign(new Error('Twilio is not set up in .env.'), { status: 503 });
  const pub = publicUrl(env);
  if (!pub) throw Object.assign(new Error('PUBLIC_URL is not set.'), { status: 503 });
  const list = await twilio(env, 'GET', `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(env.TWILIO_PHONE_NUMBER)}`);
  const num = list.incoming_phone_numbers?.[0];
  if (!num) throw Object.assign(new Error(`${env.TWILIO_PHONE_NUMBER} is not a number on this Twilio account.`), { status: 400 });
  const updated = await twilio(env, 'POST', `/IncomingPhoneNumbers/${num.sid}.json`, {
    VoiceUrl: `${pub}/telephony/voice`, VoiceMethod: 'POST',
    StatusCallback: `${pub}/telephony/status`, StatusCallbackMethod: 'POST',
  });
  return { number: updated.phone_number, voiceUrl: updated.voice_url, statusCallback: updated.status_callback };
}

/** Downloads a turn recording (WAV) from Twilio; retries briefly while Twilio finalises it. */
export async function fetchRecording(recordingUrl, env = process.env) {
  const url = /\.(wav|mp3)$/.test(recordingUrl) ? recordingUrl : `${recordingUrl}.wav`;
  for (let i = 0; i < 4; i += 1) {
    const res = await fetch(url, { headers: { Authorization: auth(env) }, signal: AbortSignal.timeout(8000) });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    if (res.status !== 404) throw new Error(`Recording HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Recording not ready');
}

/** Deletes a recording from Twilio once transcribed (callers' voices are not kept there). */
export async function deleteRecording(recordingSid, env = process.env) {
  if (!recordingSid || !twilioConfigured(env)) return;
  try {
    await twilio(env, 'DELETE', `/Recordings/${recordingSid}.json`);
  } catch (e) {
    console.error(`[thikana-phone] could not delete recording ${recordingSid}: ${e.message}`);
  }
}

export function phoneStatus(env = process.env) {
  const pub = publicUrl(env);
  return {
    configured: twilioConfigured(env),
    number: env.TWILIO_PHONE_NUMBER || null,
    publicUrl: pub,
    webhook: pub ? `${pub}/telephony/voice` : null,
    stt: phoneSttMode(env),
    signatureCheck: Boolean(env.TWILIO_AUTH_TOKEN) && String(env.TWILIO_VALIDATE).toLowerCase() !== 'false',
    trialNote: 'Twilio trial: incoming callers hear a short trial message and press a key; "Ring my phone" only reaches numbers verified in the Twilio console.',
  };
}
