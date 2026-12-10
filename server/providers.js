/**
 * One-key provider shortcuts, applied once at startup. Explicit settings always win.
 *
 *   GROQ_API_KEY   free Groq account → Whisper speech-to-text (whisper-large-v3) and the
 *                  AI parser (Llama), both through Groq's OpenAI-compatible API.
 *   MAPTILER_KEY   free MapTiler account → map tiles (instead of the public OSM tile server).
 *
 * Without keys nothing changes: browser speech, the phrase-rule parser and OSM tiles.
 */
const GROQ_BASE = 'https://api.groq.com/openai/v1';

export function applyProviderDefaults(env = process.env) {
  const groq = String(env.GROQ_API_KEY || '').trim();
  if (groq) {
    if (!String(env.WHISPER_API_KEY || '').trim()) {
      env.WHISPER_API_KEY = groq;
      env.WHISPER_API_URL ||= `${GROQ_BASE}/audio/transcriptions`;
      env.WHISPER_MODEL ||= 'whisper-large-v3';
    }
    if (!String(env.LLM_API_KEY || '').trim()) {
      env.LLM_API_KEY = groq;
      env.LLM_API_URL ||= `${GROQ_BASE}/chat/completions`;
      env.LLM_MODEL ||= 'openai/gpt-oss-120b';
    }
  }
  const maptiler = String(env.MAPTILER_KEY || '').trim();
  if (maptiler && !String(env.TILE_URL || '').trim()) {
    env.TILE_URL = `https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=${encodeURIComponent(maptiler)}`;
    env.TILE_ATTRIBUTION ||= '© MapTiler © OpenStreetMap contributors';
  }
  return {
    groq: Boolean(groq),
    maptiler: Boolean(maptiler),
  };
}

/** Which providers are in use, for /api/health (never the keys themselves). */
export function providerSummary(env = process.env) {
  const host = (u) => {
    try { return new URL(u).host; } catch { return null; }
  };
  return {
    stt: env.WHISPER_API_KEY ? host(env.WHISPER_API_URL || 'https://api.openai.com') : 'browser',
    ai: env.LLM_API_KEY ? host(env.LLM_API_URL || 'https://api.openai.com') : 'phrase rules',
    tiles: host(String(env.TILE_URL || 'https://tile.openstreetmap.org').replace(/\{[xyz]\}/g, '0')),
  };
}
