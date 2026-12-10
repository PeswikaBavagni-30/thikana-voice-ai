/**
 * Did the caller actually answer Thikana's question?
 *
 *   POST /api/answer-check { question, answer, lang } → { ok, reask?, why? }
 *
 * "I don't know" is a real answer (never pressure a caller in an emergency).
 * Not an answer: they did not hear ("what?", "repeat"), noise, or talk about something else.
 * Uses the Groq LLM when a key is set; otherwise simple rules. Any failure → ok.
 */
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = process.env.GROQ_CHECK_MODEL || 'openai/gpt-oss-20b';

const DIDNT_HEAR = /^\s*(what|what\??|sorry|pardon|huh|hmm+|ha+n?|repeat|say again|again|come again|emi|enti|emanna|em(i)? annaru|kya|kya bola|phir se|malli cheppandi|malli|enna|yenu|yaavudu|ఏమిటి|ఏంటి|మళ్ళీ|क्या|फिर से|ಏನು|என்ன)\s*[?.!]*\s*$/i;
const NOISE = /^\s*[\p{P}\s]*$/u;

export function ruleCheck(answer) {
  const a = String(answer || '').trim();
  if (!a || NOISE.test(a)) return { ok: false, why: 'empty' };
  if (DIDNT_HEAR.test(a)) return { ok: false, why: 'didnt_hear' };
  return { ok: true };
}

async function llmCheck({ question, answer, lang }) {
  const apiKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
  if (!apiKey) return null;
  const url = process.env.GROQ_API_KEY ? GROQ_URL : (process.env.LLM_API_URL || GROQ_URL);
  const model = process.env.GROQ_API_KEY ? GROQ_MODEL : (process.env.LLM_MODEL || GROQ_MODEL);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You check one turn of an emergency (road accident) call. The caller may speak English, Telugu, Hindi, Kannada, Tamil, or a romanized mix. ' +
              'Decide if the caller ANSWERED the question. Any relevant answer counts, even short ("yes", "same side", "towards X") or "I don\'t know". ' +
              'It is NOT an answer only if: they did not hear/understand the question, or they talk about something unrelated to it. ' +
              `If it is not an answer, write "reask": the same question said more simply, one short sentence, in the caller's language (${lang}), same script the question used. ` +
              'Return JSON: {"ok": true} or {"ok": false, "why": "didnt_hear|unrelated", "reask": "..."}',
          },
          { role: 'user', content: `Question: ${question}\nCaller answer: ${answer}` },
        ],
      }),
    });
    if (!res.ok) return null;
    const raw = (await res.json())?.choices?.[0]?.message?.content;
    const j = raw ? JSON.parse(raw) : null;
    if (!j || typeof j.ok !== 'boolean') return null;
    return j.ok ? { ok: true } : { ok: false, why: String(j.why || 'unrelated').slice(0, 20), reask: typeof j.reask === 'string' ? j.reask.slice(0, 240) : undefined };
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAnswer({ question, answer, lang = 'en-IN' }) {
  const r = ruleCheck(answer);
  if (!r.ok) return r;
  return (await llmCheck({ question, answer, lang })) || { ok: true };
}

export function registerAnswerCheckRoutes(app) {
  app.post('/api/answer-check', async (req, res) => {
    const { question, answer, lang } = req.body || {};
    if (typeof question !== 'string' || typeof answer !== 'string') return res.status(400).json({ error: 'question and answer are required' });
    return res.json(await checkAnswer({ question: question.slice(0, 400), answer: answer.slice(0, 400), lang: String(lang || 'en-IN').slice(0, 8) }));
  });
}
