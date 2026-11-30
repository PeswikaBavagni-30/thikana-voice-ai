/**
 * Optional server-side speech-to-text for Indian, code-mixed speech.
 *
 * Provider order (first configured wins):
 *   1. Sarvam AI  (SARVAM_API_KEY)  — Indic-first ASR, handles Telugu/Hindi + English mixing
 *   2. Whisper    (WHISPER_API_KEY) — any OpenAI-compatible /audio/transcriptions endpoint
 *
 * With no keys set, the app still runs fully on the browser Web Speech API
 * (or Wispr Flow / typing). Nothing here is required to boot.
 */

const TIMEOUT_MS = 15000;

export function getSttProvider(env = process.env) {
  if (env.SARVAM_API_KEY && env.SARVAM_API_KEY.trim()) return 'sarvam';
  if (env.WHISPER_API_KEY && env.WHISPER_API_KEY.trim()) return 'whisper';
  return 'none';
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

/**
 * @param {Buffer} audio
 * @param {{ mime?: string, lang?: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<{ transcript: string, provider: string }>}
 */
export async function transcribeAudio(audio, { mime = 'audio/webm', lang = 'te-IN', env = process.env } = {}) {
  const provider = getSttProvider(env);
  if (provider === 'none') {
    const err = new Error('No server STT key configured (set SARVAM_API_KEY or WHISPER_API_KEY).');
    err.status = 503;
    throw err;
  }

  const file = new Blob([audio], { type: mime });
  const filename = `call.${extFor(mime)}`;
  const form = new FormData();
  form.append('file', file, filename);

  if (provider === 'sarvam') {
    form.append('model', env.SARVAM_MODEL || 'saarika:v2.5');
    // "unknown" lets Sarvam auto-detect, which suits code-mixed callers.
    form.append('language_code', env.SARVAM_LANGUAGE || 'unknown');
    const body = await postForm(
      env.SARVAM_API_URL || 'https://api.sarvam.ai/speech-to-text',
      { 'api-subscription-key': env.SARVAM_API_KEY },
      form
    );
    return { transcript: String(body.transcript || '').trim(), provider };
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
  return { transcript: String(body.text || '').trim(), provider };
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
