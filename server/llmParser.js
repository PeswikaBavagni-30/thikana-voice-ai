import { parseTranscript } from './parser.js';

const VALID_TYPES = new Set([
  'petrol_pump',
  'school',
  'temple',
  'hospital',
  'bus_stop',
  'junction',
  'landmark',
  'custom',
]);
const VALID_RELATIONS = new Set(['after', 'before', 'near', 'at', 'behind', 'opposite', 'between']);
const DEFAULT_LLM_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_LLM_MODEL = 'gpt-4o-mini';

/**
 * Validates and normalizes an LLM-produced JSON object against the Thikana parser schema.
 * Throws an error if required structure is missing or malformed.
 *
 * @param {any} raw
 * @returns {{
 *   landmarks: Array<{ type: string, ordinal: number | null, relation: string | null, ref: string }>,
 *   direction: string | null,
 *   soft: string[],
 *   urgent: boolean
 * }}
 */
export function validateParsedSchema(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('LLM output must be a JSON object');
  }

  if (!Array.isArray(raw.landmarks)) {
    throw new Error('LLM output missing landmarks array');
  }

  const landmarks = raw.landmarks.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new Error('Invalid landmark entry');
    }
    if (!VALID_TYPES.has(item.type)) {
      throw new Error(`Unsupported landmark type: ${item.type}`);
    }

    let ordinal = null;
    if (item.ordinal !== null && item.ordinal !== undefined) {
      const n = Number(item.ordinal);
      if (!Number.isInteger(n) || n < 1 || n > 50) {
        throw new Error(`Invalid ordinal: ${item.ordinal}`);
      }
      ordinal = n;
    }

    let relation = null;
    if (item.relation !== null && item.relation !== undefined) {
      if (!VALID_RELATIONS.has(item.relation)) {
        throw new Error(`Invalid relation: ${item.relation}`);
      }
      relation = item.relation;
    }

    const ref = typeof item.ref === 'string' && item.ref.trim() ? item.ref.trim() : item.type;
    const out = { type: item.type, ordinal, relation, ref };
    if (typeof item.customName === 'string' && item.customName.trim()) {
      out.customName = item.customName.trim();
    }
    return out;
  });

  const direction =
    raw.direction === null || raw.direction === undefined
      ? null
      : typeof raw.direction === 'string' && raw.direction.trim()
        ? raw.direction.trim()
        : null;

  const soft = Array.isArray(raw.soft)
    ? raw.soft.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
    : [];

  if (typeof raw.urgent !== 'boolean') {
    throw new Error('LLM output missing boolean urgent field');
  }

  return {
    landmarks,
    direction,
    soft,
    urgent: raw.urgent,
  };
}

/**
 * Parses a transcript using an external OpenAI-compatible LLM when LLM_API_KEY is set,
 * validating the JSON against the parser schema and falling back to the offline rule parser
 * on any network error, timeout, or invalid output.
 *
 * @param {string} text
 * @param {string} [lang]
 * @param {object} [options]
 * @param {Array<any>} [options.customLandmarks]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {typeof fetch} [options.fetchFn]
 * @returns {Promise<{ parsed: any, mode: 'llm' | 'offline' }>}
 */
export async function parseWithOptionalLlm(
  text,
  lang = 'mixed',
  { customLandmarks = [], env = process.env, fetchFn = fetch } = {}
) {
  const apiKey = env.LLM_API_KEY?.trim();
  const rules = parseTranscript(text, lang, customLandmarks);
  if (!apiKey) {
    return { parsed: rules, mode: 'offline' };
  }
  // The phrase rules are fast, offline and tuned for the corridors: use them whenever they
  // understood something. The AI only helps with wordings the rules did not catch.
  if (rules.landmarks.length || rules.direction) {
    return { parsed: rules, mode: 'rules' };
  }

  const endpoint = env.LLM_API_URL?.trim() || DEFAULT_LLM_URL;
  const model = env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL;

  const systemPrompt = [
    'You extract emergency dispatch landmark clues from mixed Telugu/Hindi/English text.',
    'Return ONLY valid JSON matching this exact schema:',
    '{"landmarks":[{"type":"petrol_pump|school|temple|custom","ordinal":number|null,"relation":"after|near|behind|opposite"|null,"ref":string}],"direction":string|null,"soft":string[],"urgent":boolean}',
    'No markdown, no explanation.',
  ].join(' ');

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Language: ${lang}\nTranscript: ${text}` },
        ],
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      throw new Error(`LLM HTTP ${response.status}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('LLM returned empty content');
    }

    const jsonText = content.replace(/^```json\s*|\s*```$/g, '').trim();
    const candidate = JSON.parse(jsonText);
    const validated = validateParsedSchema(candidate);
    // Keep the original transcript context (the locator reads place names and
    // "just before the toll plaza" from it).
    validated.incidentContext = { ...(rules.incidentContext || {}), ...(validated.incidentContext || {}),
      originalTranscript: rules.incidentContext?.originalTranscript || text };
    if (!validated.landmarks.length && !validated.direction) return { parsed: rules, mode: 'rules' };
    return { parsed: validated, mode: 'llm' };
  } catch (_err) {
    return { parsed: rules, mode: 'offline' };
  }
}
