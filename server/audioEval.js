/**
 * Real-audio evaluation: does Thikana still find the right place when the words come from a
 * real microphone and a real speech-to-text provider, not from typed text?
 *
 *   eval/audio/manifest.json   [{ id, file, lang, text, expect?, caseId?, recordedBy?, at }]
 *   eval/audio/<id>.wav        16 kHz mono recordings (recorded in /analytics or dropped in by hand)
 *   eval/audio/report.json     last run
 *
 * For each clip and each configured STT provider (each tested alone, no fallback):
 *   1. transcribe the audio  -> latency, word error rate (WER) and character error rate (CER)
 *   2. run the transcript through the same locate pipeline a live call uses
 *   3. score the parse against the expectation (landmark types, ordinal, direction, urgency),
 *      and score the typed reference text the same way: the gap = damage done by STT.
 *
 * WER is only meaningful when the reference and the transcript use the same script
 * (a romanised "doosre petrol pump" vs Devanagari output is not an error), so such pairs are
 * flagged and left out of the WER average. The location score is the number that matters.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { transcribeAudio, sttProviderOrder } from './stt.js';
import { locate } from './locator.js';
import { defaultCorridor } from './corridors.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROVIDER_KEYS = { whisper: ['WHISPER_API_KEY'], bhashini: ['BHASHINI_API_KEY'], sarvam: ['SARVAM_API_KEY'] };

export function audioEvalDir(env = process.env) {
  return path.resolve(env.AUDIO_EVAL_DIR || path.join(ROOT, 'eval/audio'));
}

function manifestPath(dir) {
  return path.join(dir, 'manifest.json');
}

export function readManifest(dir = audioEvalDir()) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'));
  } catch {
    return [];
  }
}

function writeManifest(dir, list) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(manifestPath(dir), JSON.stringify(list, null, 2));
}

export function readReport(dir = audioEvalDir()) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Saves a recording and adds it to the manifest. */
export function saveRecording(audio, { lang, text, expect = null, caseId = null, corridorId = null, recordedBy = null, mime = 'audio/wav' }, dir = audioEvalDir()) {
  if (!Buffer.isBuffer(audio) || audio.length < 1000) throw Object.assign(new Error('Recording is empty or too short.'), { status: 400 });
  if (!String(text || '').trim()) throw Object.assign(new Error('The reference text (what was said) is required.'), { status: 400 });
  const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm';
  const id = `rec-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.${ext}`), audio);
  const item = {
    id, file: `${id}.${ext}`, mime, lang: lang || 'hi-IN', text: String(text).trim().slice(0, 400),
    expect, caseId, corridorId, recordedBy, at: new Date().toISOString(), bytes: audio.length,
  };
  writeManifest(dir, [...readManifest(dir), item]);
  return item;
}

export function deleteRecording(id, dir = audioEvalDir()) {
  const list = readManifest(dir);
  const item = list.find((x) => x.id === id);
  if (!item) return false;
  fs.rmSync(path.join(dir, item.file), { force: true });
  writeManifest(dir, list.filter((x) => x.id !== id));
  return true;
}

// ---------- text metrics ----------

function normalise(s) {
  return String(s || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

const isLatin = (s) => /[a-z]/i.test(s) && !/[ऀ-෿]/.test(s);

/** Word and character error rates; comparable=false when the two texts use different scripts. */
export function errorRates(reference, hypothesis) {
  const r = normalise(reference);
  const h = normalise(hypothesis);
  const rw = r ? r.split(' ') : [];
  const hw = h ? h.split(' ') : [];
  const comparable = isLatin(r) === isLatin(h);
  return {
    wer: rw.length ? Number((editDistance(rw, hw) / rw.length).toFixed(3)) : null,
    cer: r.length ? Number((editDistance([...r.replace(/ /g, '')], [...h.replace(/ /g, '')]) / r.replace(/ /g, '').length).toFixed(3)) : null,
    comparable,
  };
}

// ---------- location scoring ----------

function scoreParse(parsed, candidates, expect) {
  if (!expect) return null;
  const types = (parsed?.landmarks || []).map((l) => l.type);
  const checks = {
    types: JSON.stringify(types) === JSON.stringify(expect.types || []),
    ordinal: expect.ordinal === undefined ? null : (parsed?.landmarks?.[0]?.ordinal ?? null) === expect.ordinal,
    direction: expect.direction === undefined ? null : parsed?.direction === expect.direction,
    urgent: expect.urgent === undefined ? null : Boolean(parsed?.urgent) === Boolean(expect.urgent),
  };
  const top = candidates?.[0];
  return {
    ...checks,
    pinType: top ? (expect.types || []).includes(top.type) : false,
    ok: Object.values(checks).every((v) => v !== false),
  };
}

async function locateText(text, lang, corridorId) {
  // Clips describe one road; pin it so a live "which road?" question does not hide the score.
  const r = await locate({ text, lang, corridorId: corridorId || defaultCorridor()?.id || null });
  return { parsed: r.parsed, candidates: r.candidates || [], corridor: r.route?.corridor?.name || null };
}

/** Env that exposes only one STT provider, so each is measured alone (no silent fallback). */
function envFor(provider, env) {
  const e = { ...env, STT_PROVIDER: provider };
  for (const [p, keys] of Object.entries(PROVIDER_KEYS)) if (p !== provider) for (const k of keys) e[k] = '';
  return e;
}

export function configuredProviders(env = process.env) {
  return ['whisper', 'bhashini', 'sarvam'].filter((p) => sttProviderOrder(envFor(p, env), 'hi-IN').includes(p));
}

const mean = (xs) => {
  const v = xs.filter(Number.isFinite);
  return v.length ? Number((v.reduce((s, x) => s + x, 0) / v.length).toFixed(3)) : null;
};
const share = (xs) => {
  const v = xs.filter((x) => x === true || x === false);
  return v.length ? Number((v.filter(Boolean).length / v.length).toFixed(3)) : null;
};

/**
 * Runs the evaluation over every clip in the manifest.
 * @param {{ dir?: string, env?: object, providers?: string[], progress?: (msg:string)=>void, save?: boolean }} opts
 */
export async function runAudioEval({ dir = audioEvalDir(), env = process.env, providers = null, progress = () => {}, save = true } = {}) {
  const clips = readManifest(dir);
  const use = (providers?.length ? providers : configuredProviders(env)).filter((p) => configuredProviders(env).includes(p));
  if (!clips.length) throw Object.assign(new Error('No recordings yet: record a few phrases first.'), { status: 400 });
  if (!use.length) throw Object.assign(new Error('No STT key configured (WHISPER_API_KEY or BHASHINI_USER_ID + BHASHINI_API_KEY in .env).'), { status: 503 });

  const rows = [];
  for (const [i, clip] of clips.entries()) {
    const audio = fs.readFileSync(path.join(dir, clip.file));
    const reference = await locateText(clip.text, clip.lang, clip.corridorId);
    const baseline = scoreParse(reference.parsed, reference.candidates, clip.expect);
    for (const provider of use) {
      progress(`[${i + 1}/${clips.length}] ${provider}: ${clip.text}`);
      const t0 = Date.now();
      let transcript = '';
      let error = null;
      try {
        transcript = (await transcribeAudio(audio, { mime: clip.mime || 'audio/wav', lang: clip.lang, env: envFor(provider, env) })).transcript;
      } catch (e) {
        error = e.message;
      }
      const latencyMs = Date.now() - t0;
      const heard = transcript ? await locateText(transcript, clip.lang, clip.corridorId) : { parsed: null, candidates: [] };
      rows.push({
        id: clip.id, lang: clip.lang, provider, reference: clip.text, transcript, error, latencyMs,
        ...errorRates(clip.text, transcript),
        score: scoreParse(heard.parsed, heard.candidates, clip.expect),
        baseline,
        topPin: heard.candidates[0] ? { name: heard.candidates[0].name, type: heard.candidates[0].type } : null,
        referencePin: reference.candidates[0] ? { name: reference.candidates[0].name, type: reference.candidates[0].type } : null,
      });
    }
  }

  const summarise = (list) => {
    const scored = list.filter((r) => r.score);
    const samePin = list.filter((r) => r.referencePin);
    return {
      clips: list.length,
      failed: list.filter((r) => r.error).length,
      latencyMedianMs: list.length ? [...list.map((r) => r.latencyMs)].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)] : null,
      wer: mean(list.filter((r) => r.comparable && !r.error).map((r) => r.wer)),
      cer: mean(list.filter((r) => r.comparable && !r.error).map((r) => r.cer)),
      werComparable: list.filter((r) => r.comparable && !r.error).length,
      parseOk: share(scored.map((r) => r.score.ok)),
      parseOkTyped: share(scored.map((r) => r.baseline?.ok)),
      types: share(scored.map((r) => r.score.types)),
      urgent: share(scored.map((r) => r.score.urgent)),
      samePinAsTyped: share(samePin.map((r) => r.topPin?.name === r.referencePin.name)),
    };
  };

  const byProvider = Object.fromEntries(use.map((p) => [p, summarise(rows.filter((r) => r.provider === p))]));
  const byLanguage = {};
  for (const lang of [...new Set(rows.map((r) => r.lang))]) {
    byLanguage[lang] = Object.fromEntries(use.map((p) => [p, summarise(rows.filter((r) => r.lang === lang && r.provider === p))]));
  }
  const report = { ranAt: new Date().toISOString(), providers: use, clips: clips.length, byProvider, byLanguage, rows };
  if (save) fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}
