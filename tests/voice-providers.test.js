import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { transcribeAudio, sttProviderOrder } from '../server/stt.js';
import { createTtsHandler } from '../server/tts.js';
import { clearBhashiniCache } from '../server/bhashini.js';

// express is a server dependency; resolve it from there.
const express = createRequire(new URL('../server/package.json', import.meta.url))('express');

/**
 * Fake Bhashini (config + compute) and fake Whisper servers: check request shapes,
 * language routing and fallbacks without real keys.
 */
describe('Voice providers: Whisper + Bhashini', () => {
  let fake;
  let base;
  const seen = [];
  let bhashiniDown = false;

  before(async () => {
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.post('/config', (req, res) => {
      seen.push({ kind: 'config', headers: req.headers, body: req.body });
      if (req.headers.userid !== 'u1' || req.headers.ulcaapikey !== 'k1') return res.status(401).json({ message: 'bad creds' });
      const task = req.body.pipelineTasks[0];
      res.json({
        pipelineResponseConfig: [{ taskType: task.taskType, config: [{ serviceId: `svc-${task.taskType}-${task.config.language.sourceLanguage}` }] }],
        pipelineInferenceAPIEndPoint: { callbackUrl: `${base}/compute`, inferenceApiKey: { name: 'Authorization', value: 'inf-key' } },
      });
    });
    app.post('/compute', (req, res) => {
      seen.push({ kind: 'compute', headers: req.headers, body: req.body });
      if (bhashiniDown) return res.status(500).json({ message: 'down' });
      const task = req.body.pipelineTasks[0];
      if (task.taskType === 'asr') return res.json({ pipelineResponse: [{ output: [{ source: 'rendava petrol bunk daggara' }] }] });
      return res.json({ pipelineResponse: [{ audio: [{ audioContent: Buffer.from('RIFFfake').toString('base64') }] }] });
    });
    app.post('/whisper', express.raw({ type: () => true, limit: '5mb' }), (req, res) => {
      seen.push({ kind: 'whisper', headers: req.headers });
      res.json({ text: 'doosre petrol pump ke paas' });
    });
    app.post('/tts', express.json(), createTtsHandler(envFor()));
    fake = http.createServer(app);
    await new Promise((r) => fake.listen(0, r));
    base = `http://127.0.0.1:${fake.address().port}`;
  });
  after(() => new Promise((r) => fake.close(r)));
  beforeEach(() => { seen.length = 0; bhashiniDown = false; clearBhashiniCache(); });

  function envFor(extra = {}) {
    return new Proxy({}, {
      get: (_t, k) => ({
        WHISPER_API_KEY: 'wk', WHISPER_API_URL: `${base}/whisper`,
        BHASHINI_USER_ID: 'u1', BHASHINI_API_KEY: 'k1', BHASHINI_CONFIG_URL: `${base}/config`,
        ...extra,
      })[k],
    });
  }
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(2000)]);

  it('routes Telugu to Bhashini and Hindi to Whisper', async () => {
    assert.deepEqual(sttProviderOrder(envFor(), 'te-IN'), ['bhashini', 'whisper']);
    assert.deepEqual(sttProviderOrder(envFor(), 'hi-IN'), ['whisper', 'bhashini']);

    const te = await transcribeAudio(wav, { mime: 'audio/wav', lang: 'te-IN', env: envFor() });
    assert.equal(te.provider, 'bhashini');
    assert.equal(te.transcript, 'rendava petrol bunk daggara');
    const compute = seen.find((s) => s.kind === 'compute');
    assert.equal(compute.headers.authorization, 'inf-key');
    const task = compute.body.pipelineTasks[0];
    assert.equal(task.config.serviceId, 'svc-asr-te');
    assert.equal(task.config.samplingRate, 16000);
    assert.ok(compute.body.inputData.audio[0].audioContent.length > 100);

    const hi = await transcribeAudio(wav, { mime: 'audio/wav', lang: 'hi-IN', env: envFor() });
    assert.equal(hi.provider, 'whisper');
    assert.equal(seen.find((s) => s.kind === 'whisper').headers.authorization, 'Bearer wk');
  });

  it('falls back to Whisper when Bhashini fails', async () => {
    bhashiniDown = true;
    const r = await transcribeAudio(wav, { mime: 'audio/wav', lang: 'te-IN', env: envFor() });
    assert.equal(r.provider, 'whisper');
    assert.deepEqual(r.tried, ['bhashini', 'whisper']);
  });

  it('skips Bhashini for non-WAV audio instead of sending a format it cannot read', async () => {
    const r = await transcribeAudio(wav, { mime: 'audio/webm', lang: 'te-IN', env: envFor() });
    assert.equal(r.provider, 'whisper');
  });

  it('caches the Bhashini config per task and language', async () => {
    await transcribeAudio(wav, { mime: 'audio/wav', lang: 'te-IN', env: envFor() });
    await transcribeAudio(wav, { mime: 'audio/wav', lang: 'te-IN', env: envFor() });
    assert.equal(seen.filter((s) => s.kind === 'config').length, 1);
  });

  it('speaks replies with Bhashini TTS', async () => {
    const res = await fetch(`${base}/tts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Meeru ekkada unnaru?', lang: 'te-IN' }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-tts-provider'), 'bhashini');
    assert.equal(res.headers.get('content-type'), 'audio/wav');
    const task = seen.find((s) => s.kind === 'compute').body.pipelineTasks[0];
    assert.equal(task.taskType, 'tts');
    assert.equal(task.config.language.sourceLanguage, 'te');
  });
});
