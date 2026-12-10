/**
 * LLM-driven conversational emergency dispatcher.
 *
 * Uses Groq / OpenAI-compatible chat completions when GROQ_API_KEY or LLM_API_KEY is set,
 * maintaining full conversation history, detecting/adapting to the caller's language
 * (English, Telugu, Hindi, Kannada, Tamil), extracting structured emergency + location
 * details, and deciding when to ask a clarifying question vs. read back for confirmation.
 */

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

const SYSTEM_PROMPT = `You are a calm, empathetic, professional Indian emergency helpline operator (Thikana Emergency).
You are having a natural one-to-one phone conversation with a caller.

Rules:
1. Respond in the SAME language the caller just used (English, Telugu, Hindi, Kannada, Tamil, or mixed). Adapt immediately if they switch languages.
2. Never sound like a form or questionnaire. Ask AT MOST ONE short, natural question per turn, and ONLY if genuinely needed to locate the incident or assess immediate danger.
3. Never repeat a question already answered. Never pressure the caller if they say "I don't know".
4. Distinguish the CALLER'S current location from the ACCIDENT location.
5. Once you have enough location info (or the caller has nothing more to add), read back the complete interpreted location in their language and ask them to confirm.
6. Only set "confirmed": true after the caller explicitly confirms your read-back.

Return ONLY valid JSON with this exact schema:
{
  "reply": "string (what you say to the caller)",
  "lang": "en-IN | te-IN | hi-IN | kn-IN | ta-IN",
  "stage": "emergency | location | clarification | verification | dispatch",
  "readyToReadBack": boolean,
  "confirmed": boolean,
  "extracted": {
    "incidentType": "string or null",
    "injuries": "string or null",
    "accidentLocation": "string or null (landmark/road/area for the locator)",
    "callerLocation": "string or null",
    "roadSide": "same | opposite | null",
    "direction": "string or null",
    "relation": "before | after | at | null",
    "unconfirmed": ["string"]
  }
}`;

export function isConversationalLlmEnabled() {
  return Boolean(process.env.GROQ_API_KEY || process.env.LLM_API_KEY);
}

export async function runConversationalTurn({ history = [], callerText, resolvedSummary = null, lang = 'en-IN' }) {
  const apiKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
  if (!apiKey) return null;

  const url = process.env.GROQ_API_KEY ? GROQ_URL : (process.env.LLM_API_URL || GROQ_URL);
  const model = process.env.GROQ_API_KEY ? GROQ_MODEL : (process.env.LLM_MODEL || GROQ_MODEL);

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.map((m) => ({ role: m.role === 'caller' ? 'user' : 'assistant', content: m.text })),
    {
      role: 'user',
      content: resolvedSummary
        ? `Caller said: "${callerText}"\n[System: Current resolved map match: ${resolvedSummary}. Preferred lang: ${lang}]`
        : `Caller said: "${callerText}"\n[System: Preferred lang: ${lang}]`,
    },
  ];

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, temperature: 0.2, response_format: { type: 'json_object' }, messages }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content;
  if (!raw) throw new Error('Empty LLM response');
  return JSON.parse(raw);
}

export async function predictAccidentLocation(transcript) {
  const apiKey = process.env.GROQ_API_KEY || process.env.LLM_API_KEY;
  if (!apiKey || !transcript) return null;
  const url = process.env.GROQ_API_KEY ? GROQ_URL : (process.env.LLM_API_URL || GROQ_URL);
  const model = process.env.GROQ_API_KEY ? GROQ_MODEL : (process.env.LLM_MODEL || GROQ_MODEL);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Extract the ACCIDENT location (not the caller location) from the caller transcript. Return JSON: { "accidentQuery": "landmark, road, city", "callerQuery": "caller landmark or null", "direction": "string or null" }',
        },
        { role: 'user', content: transcript },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const raw = data?.choices?.[0]?.message?.content;
  return raw ? JSON.parse(raw) : null;
}
