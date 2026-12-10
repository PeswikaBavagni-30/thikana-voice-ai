/**
 * Bhashini (Govt of India, ULCA pipeline API): Indic speech-to-text and text-to-speech.
 *
 *   BHASHINI_USER_ID      your ULCA user id        (Bhashini profile → "User ID")
 *   BHASHINI_API_KEY      your ULCA API key         (Bhashini profile → "API key")
 *   BHASHINI_PIPELINE_ID  optional, default MeitY pipeline 64392f96daac500b55c543cd
 *
 * Two steps per task+language: a config call returns the compute URL, its auth header and
 * the serviceId (cached for an hour), then the compute call does the work.
 * Built from Bhashini's documented request shapes; verify with real keys before demo day.
 */
const CONFIG_URL = 'https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline';
const DEFAULT_PIPELINE = '64392f96daac500b55c543cd';
const CONFIG_TTL_MS = 60 * 60 * 1000;
const configCache = new Map(); // `${task}|${lang}` -> { at, callbackUrl, authName, authValue, serviceId }

export function bhashiniConfigured(env = process.env) {
  return Boolean(env.BHASHINI_USER_ID && env.BHASHINI_API_KEY);
}

/** 'te-IN' -> 'te'; Odia is 'or' in Bhashini. */
export function bhashiniLang(lang = 'hi-IN') {
  return String(lang || 'hi').split('-')[0].toLowerCase() || 'hi';
}

async function postJson(url, headers, body, timeoutMs = 15000) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Bhashini HTTP ${res.status}: ${data?.message || data?.detail || 'request failed'}`);
  return data;
}

async function getConfig(task, lang, env) {
  const key = `${task}|${lang}`;
  const hit = configCache.get(key);
  if (hit && Date.now() - hit.at < CONFIG_TTL_MS) return hit;

  const data = await postJson(
    env.BHASHINI_CONFIG_URL || CONFIG_URL,
    { userID: env.BHASHINI_USER_ID, ulcaApiKey: env.BHASHINI_API_KEY },
    {
      pipelineTasks: [{ taskType: task, config: { language: { sourceLanguage: lang } } }],
      pipelineRequestConfig: { pipelineId: env.BHASHINI_PIPELINE_ID || DEFAULT_PIPELINE },
    }
  );
  const endpoint = data?.pipelineInferenceAPIEndPoint;
  const serviceId = data?.pipelineResponseConfig?.[0]?.config?.[0]?.serviceId;
  if (!endpoint?.callbackUrl || !endpoint?.inferenceApiKey?.value || !serviceId) {
    throw new Error(`Bhashini has no ${task} model for language "${lang}"`);
  }
  const cfg = {
    at: Date.now(),
    callbackUrl: endpoint.callbackUrl,
    authName: endpoint.inferenceApiKey.name || 'Authorization',
    authValue: endpoint.inferenceApiKey.value,
    serviceId,
  };
  configCache.set(key, cfg);
  return cfg;
}

/**
 * Speech-to-text. Expects 16 kHz mono WAV (the browser converts before upload).
 * @returns {Promise<string>} transcript
 */
/** Sample rate from a WAV header (phone audio is 8 kHz, browser recordings 16 kHz). */
export function wavSampleRate(buf) {
  const b = Buffer.from(buf || []);
  if (b.length >= 28 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') {
    const rate = b.readUInt32LE(24);
    if ([8000, 16000, 22050, 44100, 48000].includes(rate)) return rate;
  }
  return 16000;
}

export async function bhashiniAsr(wavBuffer, lang, env = process.env) {
  const l = bhashiniLang(lang);
  const cfg = await getConfig('asr', l, env);
  const data = await postJson(cfg.callbackUrl, { [cfg.authName]: cfg.authValue }, {
    pipelineTasks: [{
      taskType: 'asr',
      config: { language: { sourceLanguage: l }, serviceId: cfg.serviceId, audioFormat: 'wav', samplingRate: wavSampleRate(wavBuffer) },
    }],
    inputData: { audio: [{ audioContent: Buffer.from(wavBuffer).toString('base64') }] },
  });
  return String(data?.pipelineResponse?.[0]?.output?.[0]?.source || '').trim();
}

/**
 * Text-to-speech.
 * @returns {Promise<Buffer>} WAV audio
 */
export async function bhashiniTts(text, lang, env = process.env) {
  const l = bhashiniLang(lang);
  const cfg = await getConfig('tts', l, env);
  const data = await postJson(cfg.callbackUrl, { [cfg.authName]: cfg.authValue }, {
    pipelineTasks: [{
      taskType: 'tts',
      config: { language: { sourceLanguage: l }, serviceId: cfg.serviceId, gender: env.BHASHINI_TTS_GENDER || 'female' },
    }],
    inputData: { input: [{ source: text }] },
  }, 10000);
  const b64 = data?.pipelineResponse?.[0]?.audio?.[0]?.audioContent;
  if (!b64) throw new Error('Bhashini TTS returned no audio');
  return Buffer.from(b64, 'base64');
}

export function clearBhashiniCache() {
  configCache.clear();
}
