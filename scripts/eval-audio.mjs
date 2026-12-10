#!/usr/bin/env node
/**
 * Real-audio evaluation from the command line (same engine as the /analytics page).
 *
 *   npm run eval:audio                      every configured STT provider
 *   npm run eval:audio -- whisper           only Whisper
 *   npm run eval:audio -- --rows            also print every clip
 *
 * Recordings live in eval/audio (record them in /analytics → "Record test phrases").
 * Needs WHISPER_API_KEY and/or BHASHINI_USER_ID + BHASHINI_API_KEY in .env.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadDataset } from '../server/dataLoader.js';
import { initCorridors } from '../server/corridors.js';
import { runAudioEval } from '../server/audioEval.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
process.env.GEOCODER ??= 'local';

const args = process.argv.slice(2);
const providers = args.filter((a) => !a.startsWith('--'));
const data = path.join(ROOT, 'data');
initCorridors(loadDataset(data, { log: false }), data);

const pct = (x) => (x == null ? '  n/a' : `${Math.round(x * 100)}%`.padStart(5));
try {
  const r = await runAudioEval({ providers, progress: (m) => process.stderr.write(`  ${m}\n`) });
  console.log(`\nThikana real-audio eval — ${r.clips} recordings, providers: ${r.providers.join(', ')}\n`);
  console.log('  provider   clips  failed  median ms   WER    CER   location ok  (typed text)  same pin as typed');
  for (const [p, s] of Object.entries(r.byProvider)) {
    console.log(`  ${p.padEnd(9)} ${String(s.clips).padStart(5)} ${String(s.failed).padStart(7)} ${String(s.latencyMedianMs ?? '-').padStart(10)}  ${pct(s.wer)}  ${pct(s.cer)}       ${pct(s.parseOk)}        ${pct(s.parseOkTyped)}            ${pct(s.samePinAsTyped)}`);
  }
  console.log('\n  WER/CER only over clips whose transcript uses the same script as the reference.');
  if (args.includes('--rows')) {
    for (const x of r.rows) console.log(`\n  [${x.provider} ${x.lang}] "${x.reference}"\n     heard: "${x.transcript || x.error}"  -> ${x.topPin?.name || 'no pin'} ${x.score ? (x.score.ok ? '✓' : '✗') : ''}`);
  }
  console.log('\n  Report saved to eval/audio/report.json\n');
} catch (e) {
  console.error(`\n  ${e.message}\n`);
  process.exitCode = 1;
}
