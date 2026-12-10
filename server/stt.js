/**
 * Optional server-side speech-to-text for Indian, code-mixed speech.
 *
 * Providers (any combination may be configured):
 *   whisper   WHISPER_API_KEY                     OpenAI-compatible /audio/transcriptions
 *   bhashini  BHASHINI_USER_ID + BHASHINI_API_KEY Govt of India Indic ASR
 *   sarvam    SARVAM_API_KEY                      optional, tried last
 *
 * Order depends on the caller's language: Indic languages other than Hindi go to Bhashini
 * first (Whisper is weak on Telugu/Tamil/Kannada); Hindi and English go to Whisper first.
 * If a provider fails, the next one is tried. STT_PROVIDER=whisper|bhashini|sarvam forces one first.
 * With no keys set, the app runs on the browser Web Speech API (or Wispr Flow / typing).
 */
import { bhashiniAsr, bhashiniConfigured } from './bhashini.js';

const TIMEOUT_MS = 15000;

function available(env) {
  return {
    whisper: Boolean(env.WHISPER_API_KEY && env.WHISPER_API_KEY.trim()),
    bhashini: bhashiniConfigured(env),
    sarvam: Boolean(env.SARVAM_API_KEY && env.SARVAM_API_KEY.trim()),
  };
}

/** Providers to try, in order, for a language. */
export function sttProviderOrder(env = process.env, lang = 'hi-IN') {
  const base = String(lang || 'hi').split('-')[0];
  const indicFirst = !['hi', 'en'].includes(base);
  let order = indicFirst ? ['bhashini', 'whisper', 'sarvam'] : ['whisper', 'bhashini', 'sarvam'];
  const forced = String(env.STT_PROVIDER || '').toLowerCase();
  if (order.includes(forced)) order = [forced, ...order.filter((p) => p !== forced)];
  const ok = available(env);
  return order.filter((p) => ok[p]);
}

/** Primary provider (for /api/health): 'whisper' | 'bhashini' | 'sarvam' | 'none'. */
export function getSttProvider(env = process.env, lang = 'hi-IN') {
  return sttProviderOrder(env, lang)[0] || 'none';
}

function extFor(mime = '') {
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mp4') || mime.includes('m4a')) return 'm4a';
  if (mime.includes('wav')) return 'wav';
  return 'webm';
}

async function postForm(url, headers, form) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers, body: form, signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.error?.message || body?.message || `STT HTTP ${res.status}`);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWith(provider, audio, { mime, lang, env }) {
  if (provider === 'bhashini') {
    if (!mime.includes('wav')) throw new Error('Bhashini needs 16 kHz WAV audio');
    return bhashiniAsr(audio, lang, env);
  }
  const file = new Blob([audio], { type: mime });
  const form = new FormData();
  form.append('file', file, `call.${extFor(mime)}`);

  if (provider === 'sarvam') {
    form.append('model', env.SARVAM_MODEL || 'saarika:v2.5');
    // "unknown" lets Sarvam auto-detect, which suits code-mixed callers.
    form.append('language_code', env.SARVAM_LANGUAGE || 'unknown');
    const body = await postForm(
      env.SARVAM_API_URL || 'https://api.sarvam.ai/speech-to-text',
      { 'api-subscription-key': env.SARVAM_API_KEY },
      form
    );
    return String(body.transcript || '').trim();
  }

  form.append('model', env.WHISPER_MODEL || 'whisper-1');
  const base = String(lang || '').split('-')[0];
  if (base) form.append('language', base);
  // Prompting Whisper with domain vocabulary improves landmark-word recall.
  form.append(
    'prompt',
    'Emergency caller on Indian highway. Words: petrol bunk, petrol pump, school, badi, mandir, gudi, temple, ke paas, ke baad, tarvata, pakkana, doosra, rendo, side, taraf, vaipu.'
  );
  const body = await postForm(
    env.WHISPER_API_URL || 'https://api.openai.com/v1/audio/transcriptions',
    { Authorization: `Bearer ${env.WHISPER_API_KEY}` },
    form
  );
  return String(body.text || '').trim();
}

/**
 * Tries each configured provider for the language until one returns text.
 * @param {Buffer} audio
 * @param {{ mime?: string, lang?: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<{ transcript: string, provider: string, tried: string[] }>}
 */
export async function transcribeAudio(audio, { mime = 'audio/webm', lang = 'te-IN', env = process.env } = {}) {
  const order = sttProviderOrder(env, lang);
  if (!order.length) {
    const err = new Error('No server STT key configured (set WHISPER_API_KEY or BHASHINI_USER_ID + BHASHINI_API_KEY).');
    err.status = 503;
    throw err;
  }
  const tried = [];
  let lastError = null;
  for (const provider of order) {
    tried.push(provider);
    try {
      const transcript = await transcribeWith(provider, audio, { mime, lang, env });
      if (transcript) return { transcript, provider, tried };
      lastError = new Error(`${provider} returned no speech`);
    } catch (e) {
      lastError = e;
      console.error(`[thikana-stt] ${provider} failed: ${e.message}`);
    }
  }
  const err = new Error(lastError?.message || 'Transcription failed');
  err.status = 502;
  throw err;
}

export function createTranscribeHandler() {
  return async (req, res) => {
    const audio = req.body;
    if (!Buffer.isBuffer(audio) || audio.length < 500) {
      return res.status(400).json({ error: 'Send recorded audio as the raw request body.' });
    }
    try {
      const result = await transcribeAudio(audio, {
        mime: req.get('content-type') || 'audio/webm',
        lang: req.query.lang,
      });
      return res.status(200).json(result);
    } catch (error) {
      return res.status(error.status || 502).json({ error: error.message || 'Transcription failed' });
    }
  };
}
