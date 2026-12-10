/**
 * Optional server text-to-speech for the caller app (natural Indic voices).
 *
 *   Bhashini (BHASHINI_USER_ID + BHASHINI_API_KEY) → tried first
 *   Sarvam   (SARVAM_API_KEY)                      → optional second choice
 *   Neither / both fail → 501/502 and the caller app uses the browser's speechSynthesis.
 *
 * Sarvam overrides: SARVAM_TTS_URL, SARVAM_TTS_MODEL, SARVAM_TTS_SPEAKER.
 * Built against the providers' documented request shapes; verify with real keys before demo day.
 */
import { bhashiniConfigured, bhashiniTts } from './bhashini.js';
const SUPPORTED = new Set(['hi-IN', 'te-IN', 'ta-IN', 'kn-IN', 'ml-IN', 'mr-IN', 'bn-IN', 'gu-IN', 'pa-IN', 'od-IN', 'en-IN']);
const cache = new Map(); // `${lang}|${text}` -> Buffer (prompts repeat a lot)
const MAX_CACHE = 200;

function ttsOrder(env) {
  return [bhashiniConfigured(env) && 'bhashini', env.SARVAM_API_KEY && 'sarvam'].filter(Boolean);
}

export function getTtsProvider(env = process.env) {
  return ttsOrder(env)[0] || 'browser';
}

async function sarvamTts(text, lang, env) {
  const res = await fetch(env.SARVAM_TTS_URL || 'https://api.sarvam.ai/text-to-speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-subscription-key': env.SARVAM_API_KEY },
    body: JSON.stringify({
      text,
      target_language_code: lang === 'or-IN' ? 'od-IN' : lang,
      model: env.SARVAM_TTS_MODEL || 'bulbul:v2',
      speaker: env.SARVAM_TTS_SPEAKER || 'anushka',
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Sarvam TTS HTTP ${res.status}`);
  const body = await res.json();
  const b64 = body?.audios?.[0];
  if (!b64) throw new Error('Sarvam TTS returned no audio');
  return Buffer.from(b64, 'base64');
}

export function createTtsHandler(env = process.env) {
  return async (req, res) => {
    const text = String(req.body?.text || '').trim().slice(0, 500);
    const lang = String(req.body?.lang || 'hi-IN');
    if (!text) return res.status(400).json({ error: 'text is required.' });
    const order = ttsOrder(env);
    if (!order.length) return res.status(501).json({ error: 'Server TTS not configured.', fallback: 'browser' });
    const target = lang === 'or-IN' ? 'od-IN' : lang;
    if (!SUPPORTED.has(target)) return res.status(400).json({ error: 'Unsupported language.', fallback: 'browser' });

    const key = `${lang}|${text}`;
    const cached = cache.get(key);
    if (cached) return res.type('audio/wav').set('X-TTS-Provider', cached.provider).send(cached.audio);
    for (const provider of order) {
      try {
        const audio = provider === 'bhashini' ? await bhashiniTts(text, lang, env) : await sarvamTts(text, lang, env);
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
        cache.set(key, { audio, provider });
        return res.type('audio/wav').set('X-TTS-Provider', provider).send(audio);
      } catch (e) {
        console.error(`[thikana-tts] ${provider} failed: ${e.message}`);
      }
    }
    return res.status(502).json({ error: 'TTS providers failed.', fallback: 'browser' });
  };
}
