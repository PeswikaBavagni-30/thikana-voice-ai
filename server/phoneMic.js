/**
 * Phone mic: a dispatcher pairs a phone as a wireless microphone for the console.
 * What is said on the phone (/mic?c=CODE) appears in the dispatcher's transcript box,
 * and the console finds the location exactly as if it had been typed or dictated there.
 *
 *   POST /api/mic/pair          (dispatcher)            → { code }   same code every time
 *   POST /api/mic/pair?new=1    (dispatcher)            → { code }   replace it (old phones unpaired)
 *   POST /api/mic/text          { code, text, final }   → 204   (from the phone)
 *   POST /api/mic/say           (dispatcher) { code, text, options, kind } → 204
 *                               Thikana's question / read-back, spoken and shown on the phone
 *   POST /api/mic/status        { code }                → { ok } (phone checks its code)
 *
 * The code is kept in data/phone-mic.json (or PHONE_MIC_CODE), so the phone link stays the
 * same across restarts: bookmark it once. It only lets the phone talk to the console's
 * conversation; it cannot read calls, confirm a location or dispatch.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bus } from './events.js';

const MAX_TEXT = 1000;
const STORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/phone-mic.json');
const codes = new Map(); // code -> { lastAt }

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (const b of crypto.randomBytes(6)) c += alphabet[b % alphabet.length];
  return c;
}

function loadCode(env = process.env) {
  const fixed = String(env.PHONE_MIC_CODE || '').trim().toUpperCase();
  if (/^[A-Z0-9]{4,12}$/.test(fixed)) return fixed;
  try {
    const saved = JSON.parse(fs.readFileSync(STORE, 'utf8'))?.code;
    if (/^[A-Z0-9]{4,12}$/.test(saved || '')) return saved;
  } catch (_e) { /* first run */ }
  return null;
}

function saveCode(code) {
  try {
    fs.mkdirSync(path.dirname(STORE), { recursive: true });
    fs.writeFileSync(STORE, JSON.stringify({ code, createdAt: new Date().toISOString() }, null, 2));
  } catch (e) {
    console.error(`[thikana-mic] could not save pairing code: ${e.message}`);
  }
}

function currentCode({ renew = false } = {}) {
  let code = renew ? null : [...codes.keys()][0] || loadCode();
  if (!code) {
    code = newCode();
    saveCode(code);
  }
  codes.clear();
  codes.set(code, { lastAt: 0 });
  return code;
}

/** True when this is the console's current phone code (used by the socket handshake too). */
export function validMicCode(code) {
  const c = String(code || '').toUpperCase();
  if (!codes.size) currentCode();
  return codes.has(c);
}

function valid(code) {
  return validMicCode(code) ? codes.get(String(code).toUpperCase()) : null;
}

export function registerPhoneMicRoutes(app, { dispatcherOnly }) {
  app.post('/api/mic/pair', dispatcherOnly, (req, res) => {
    const renew = req.query?.new === '1';
    const code = currentCode({ renew });
    if (renew) saveCode(code);
    res.json({ code });
  });

  app.post('/api/mic/say', dispatcherOnly, (req, res) => {
    const code = String(req.body?.code || '').toUpperCase();
    if (!valid(code)) return res.status(404).json({ error: 'unknown phone code' });
    const text = String(req.body?.text || '').slice(0, MAX_TEXT).trim();
    const options = Array.isArray(req.body?.options) ? req.body.options.slice(0, 6).map((o) => String(o).slice(0, 80)) : [];
    const kind = ['question', 'yesno', 'info', 'done'].includes(req.body?.kind) ? req.body.kind : 'info';
    const lang = String(req.body?.lang || '').slice(0, 10) || 'en-IN';
    if (!text) return res.status(400).json({ error: 'text required' });
    bus.emit('phoneMicSay', { code, text, options, kind, lang, at: Date.now() });
    res.status(204).end();
  });

  app.post('/api/mic/status', (req, res) => {
    res.json({ ok: Boolean(valid(req.body?.code)) });
  });

  app.post('/api/mic/text', (req, res) => {
    const code = String(req.body?.code || '').toUpperCase();
    const entry = valid(code);
    if (!entry) return res.status(404).json({ error: 'Unknown pairing code. Scan the QR on the console again.' });
    const final = Boolean(req.body?.final);
    const now = Date.now();
    // Interim updates are throttled; final text always goes through.
    if (!final && now - entry.lastAt < 150) return res.status(204).end();
    entry.lastAt = now;
    const text = String(req.body?.text || '').slice(0, MAX_TEXT).trim();
    const lang = String(req.body?.lang || '').slice(0, 10) || null;
    if (!text) return res.status(204).end();
    bus.emit('phoneMic', { code, text, final, lang, at: now });
    res.status(204).end();
  });
}
