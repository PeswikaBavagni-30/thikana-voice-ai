import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { resetDispatch } from '../server/dispatch.js';
import { resetCalls } from '../server/telephony.js';
import { resetAudit } from '../server/events.js';
import { errorRates } from '../server/audioEval.js';

/**
 * Phase 6: analytics over real call/job flow, and the real-audio eval pipeline
 * (recording upload -> fake Whisper -> locate -> scored report). No internet.
 */
describe('Phase 6: analytics + real-audio evaluation', () => {
  let server;
  let base;
  let whisper;
  let heard = 'Hyderabad side doosre petrol pump ke paas';
  let tmp;
  const saved = {};
  const ENV = ['WHISPER_API_KEY', 'WHISPER_API_URL', 'BHASHINI_USER_ID', 'BHASHINI_API_KEY', 'SARVAM_API_KEY', 'AUDIO_EVAL_DIR', 'STT_PROVIDER'];

  const req = (p, body, { method, headers, raw } = {}) =>
    fetch(base + p, {
      method: method || (body || raw ? 'POST' : 'GET'),
      headers: raw ? { 'Content-Type': 'audio/wav' } : { 'Content-Type': 'application/json', ...headers },
      body: raw || (body && JSON.stringify(body)),
    }).then(async (r) => ({ status: r.status, body: r.status === 204 ? {} : await r.json().catch(() => ({})) }));

  before(async () => {
    for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
    resetCalls(); resetDispatch(); resetAudit();
    whisper = http.createServer((_q, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ text: heard })); });
    await new Promise((r) => whisper.listen(0, r));
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-p6-'));
    process.env.AUDIO_EVAL_DIR = tmp;
    const app = createApp();
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close(); whisper.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it('error rates: identical text is 0, different scripts are not compared', () => {
    assert.deepEqual(errorRates('doosre petrol pump', 'Doosre petrol pump.'), { wer: 0, cer: 0, comparable: true });
    assert.equal(errorRates('doosre petrol pump ke paas', 'doosre petrol bank ke paas').wer, 0.2);
    assert.equal(errorRates('doosre petrol pump', 'दूसरे पेट्रोल पंप').comparable, false);
  });

  it('analytics follow a call from first words to an ambulance arriving', async () => {
    const start = (await req('/api/caller/start', { lang: 'hi-IN' })).body;
    let out = (await req('/api/caller/turn', { callId: start.callId, token: start.token, text: 'Hyderabad side doosre petrol pump ke paas' })).body;
    for (let i = 0; i < 8 && !out.end; i += 1) {
      out = (await req('/api/caller/turn', { callId: start.callId, token: start.token, text: out.step === 'clarify' ? out.options?.[0] || 'bus stop' : 'haan' })).body;
    }
    assert.equal(out.status, 'pending_dispatcher');
    const call = (await req('/api/live-calls')).body.calls.find((c) => c.id === start.callId);
    assert.equal((await req(`/telephony/dispatcher-confirm/${start.callId}`, { candidateId: call.candidates[0].id })).status, 200);
    const job = (await req('/api/dispatch/jobs', { unitId: 'AMB-01', callId: start.callId })).body.job;
    assert.equal((await req(`/api/driver/jobs/${job.id}/status`, { status: 'accepted' })).status, 200);
    assert.equal((await req(`/api/driver/jobs/${job.id}/status`, { status: 'arrived' })).status, 200);
    await req('/api/caller/start', { lang: 'te-IN' }); // a second call, still in progress

    const a = (await req('/api/analytics?hours=1')).body;
    assert.equal(a.calls.total, 2);
    assert.equal(a.calls.active, 1);
    assert.deepEqual(a.calls.byChannel, [{ key: 'web', n: 2 }]);
    assert.ok(a.calls.byLanguage.some((x) => x.key === 'te-IN'));
    assert.equal(a.outcomes.locatedByVoice, 1);
    assert.equal(a.outcomes.voiceLocateRate, 1);
    assert.equal(a.timings.callToLocation.n, 1);
    assert.equal(a.timings.callToDispatch.n, 1);
    assert.equal(a.timings.dispatchToArrive.n, 1);
    assert.equal(a.jobs.total, 1);
    assert.equal(a.calls.perHour.length, 1);
    assert.equal(a.calls.perHour[0].n, 2);
  });

  it('analytics need the dispatcher role when login is on', async () => {
    process.env.AUTH_ENABLED = 'true';
    try {
      assert.equal((await req('/api/analytics')).status, 401);
      assert.equal((await req('/api/eval/audio')).status, 401);
    } finally {
      delete process.env.AUTH_ENABLED;
    }
  });

  it('records a labelled phrase, refuses to run without a speech key', async () => {
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4000)]);
    assert.equal((await req('/api/eval/recordings?caseId=0', null, { raw: Buffer.from('x') })).status, 400, 'too short');
    const rec = await req('/api/eval/recordings?caseId=0', null, { raw: wav });
    assert.equal(rec.status, 201);
    assert.equal(rec.body.recording.text, 'Hyderabad side doosre petrol pump ke paas');
    assert.equal(rec.body.recording.expect.ordinal, 2);
    assert.ok(fs.existsSync(path.join(tmp, rec.body.recording.file)));
    const d = (await req('/api/eval/audio')).body;
    assert.equal(d.recordings.length, 1);
    assert.ok(d.cases.length > 10);
    assert.deepEqual(d.providers, []);
    assert.equal((await req('/api/eval/audio/run', {})).status, 503);
  });

  it('scores each provider: a good transcript keeps the pin, a bad one is caught', async () => {
    process.env.WHISPER_API_KEY = 'test-key';
    process.env.WHISPER_API_URL = `http://127.0.0.1:${whisper.address().port}/v1/audio/transcriptions`;
    let r = (await req('/api/eval/audio/run', {})).body.report;
    assert.deepEqual(r.providers, ['whisper']);
    const s = r.byProvider.whisper;
    assert.equal(s.clips, 1);
    assert.equal(s.failed, 0);
    assert.equal(s.wer, 0);
    assert.equal(s.parseOk, 1);
    assert.equal(s.parseOkTyped, 1);
    assert.equal(s.samePinAsTyped, 1);
    assert.ok(fs.existsSync(path.join(tmp, 'report.json')));

    heard = 'Hyderabad side pehla school'; // STT misheard: wrong landmark and ordinal
    r = (await req('/api/eval/audio/run', {})).body.report;
    assert.equal(r.byProvider.whisper.parseOk, 0);
    assert.equal(r.byProvider.whisper.parseOkTyped, 1, 'typed text still right: the loss is from speech recognition');
    assert.ok(r.byProvider.whisper.wer > 0);
    assert.equal((await req('/api/eval/audio')).body.report.ranAt, r.ranAt);
  });

  it('deletes a recording', async () => {
    const [rec] = (await req('/api/eval/audio')).body.recordings;
    assert.equal((await req(`/api/eval/recordings/${rec.id}`, null, { method: 'DELETE' })).status, 204);
    assert.equal((await req('/api/eval/audio')).body.recordings.length, 0);
  });
});
