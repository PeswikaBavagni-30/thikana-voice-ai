/**
 * Voice bridges around the dispatcher (who speaks through Wispr Flow into text boxes):
 *
 *   Ask the caller   POST /api/ask-caller { code, text, lang }  dispatcher's English → caller's language,
 *                    spoken on the paired phone. The caller's answer comes back as "__ASKANS__:" text and
 *                    POST /api/translate { text, to: 'en-IN' } turns it into English for the console.
 *   Talk to control  POST /api/driver/talk { unitId, text }      driver → dispatchers (shown + spoken)
 *                    POST /api/radio/reply { unitId, text }      dispatcher → that ambulance (spoken)
 *
 * Translation uses the Groq LLM when a key is set; without one the text passes through unchanged.
 */
import { bus } from './events.js';

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = process.env.GROQ_CHECK_MODEL || 'openai/gpt-oss-20b';
const NAMES = { 'en-IN': 'English', 'te-IN': 'Telugu', 'hi-IN': 'Hindi', 'kn-IN': 'Kannada', 'ta-IN': 'Tamil', 'ml-IN': 'Malayalam', 'mr-IN': 'Marathi', 'bn-IN': 'Bengali', 'gu-IN': 'Gujarati' };
const MAX = 400;
const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, MAX);

export async function translate(text, to = 'en-IN', { asQuestion = false } = {}) {
  const t = clean(text);
  const apiKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
  if (!t || !apiKey) return t;
  const lang = NAMES[to] || 'English';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(process.env.GROQ_API_KEY ? GROQ_URL : (process.env.LLM_API_URL || GROQ_URL), {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: process.env.GROQ_API_KEY ? MODEL : (process.env.LLM_MODEL || MODEL),
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: asQuestion
              ? `An emergency dispatcher wants to ask a road-accident caller something. The user message is the dispatcher's note about what to ask. Rewrite THAT note, and only that, as ONE short, polite question spoken directly to the caller (turn "ask him if X" into a direct question about X), in ${lang}, written in ${lang}'s own script. Do not add or change any facts, names or places. Reply with the question only.`
              : `Translate into ${lang} for an emergency dispatcher. The input may be romanized Telugu/Hindi/Kannada/Tamil or mixed. Keep place names as they are. Reply with the translation only.`,
          },
          { role: 'user', content: t },
        ],
      }),
    });
    if (!res.ok) return t;
    const out = clean((await res.json())?.choices?.[0]?.message?.content);
    return out || t;
  } catch (_e) {
    return t;
  } finally {
    clearTimeout(timer);
  }
}

export function registerTalkRoutes(app, { dispatcherOnly, driverOnly }) {
  app.post('/api/ask-caller', dispatcherOnly, async (req, res) => {
    const code = String(req.body?.code || '').toUpperCase().slice(0, 12);
    const text = clean(req.body?.text);
    const lang = String(req.body?.lang || 'en-IN').slice(0, 8);
    if (!code || !text) return res.status(400).json({ error: 'code and text are required' });
    const said = await translate(text, lang, { asQuestion: true });
    bus.emit('phoneMicSay', { code, text: said, original: text, options: [], kind: 'ask', lang, at: Date.now() });
    return res.json({ said });
  });

  app.post('/api/translate', dispatcherOnly, async (req, res) => {
    const text = clean(req.body?.text);
    if (!text) return res.status(400).json({ error: 'text required' });
    return res.json({ text: await translate(text, String(req.body?.to || 'en-IN').slice(0, 8)) });
  });

  app.post('/api/driver/talk', driverOnly, (req, res) => {
    const unitId = String(req.user?.unitId || req.body?.unitId || '').slice(0, 40);
    const text = clean(req.body?.text);
    if (!unitId || !text) return res.status(400).json({ error: 'unitId and text are required' });
    bus.emit('radio', { from: 'driver', unitId, text, at: Date.now() });
    return res.status(204).end();
  });

  app.post('/api/radio/reply', dispatcherOnly, (req, res) => {
    const unitId = String(req.body?.unitId || '').slice(0, 40);
    const text = clean(req.body?.text);
    if (!unitId || !text) return res.status(400).json({ error: 'unitId and text are required' });
    bus.emit('radio', { from: 'control', unitId, text, at: Date.now() });
    return res.status(204).end();
  });
}
