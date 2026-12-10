import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { toE164, twilioSignature } from '../server/phoneLine.js';
import { resetCalls } from '../server/telephony.js';

/**
 * Phase 7: real phone line on a Twilio trial. A fake Twilio REST API + fake Whisper stand in
 * for the internet; the real /telephony/* flow runs unchanged.
 */
describe('Phase 7: Twilio phone line', () => {
  let server;
  let base;
  let fake;
  let fakeBase;
  const seen = [];
  const KEYS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_API_BASE', 'TWILIO_VALIDATE', 'PUBLIC_URL',
    'TELEPHONY_STT', 'WHISPER_API_KEY', 'WHISPER_API_URL', 'BHASHINI_USER_ID', 'BHASHINI_API_KEY', 'SARVAM_API_KEY', 'STT_PROVIDER'];
  const saved = {};
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(3000)]);

  before(async () => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    fake = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const params = Object.fromEntries(new URLSearchParams(body));
        seen.push({ method: req.method, url: req.url, params, auth: req.headers.authorization });
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/whisper')) return res.end(JSON.stringify({ text: 'Hyderabad side doosre petrol pump ke paas' }));
        if (req.url === '/rec/RE1.wav') { res.setHeader('Content-Type', 'audio/wav'); return res.end(wav); }
        if (req.url.endsWith('/Calls.json')) {
          if (params.To.endsWith('0000')) { res.statusCode = 400; return res.end(JSON.stringify({ code: 21219, message: 'unverified' })); }
          res.statusCode = 201;
          return res.end(JSON.stringify({ sid: 'CA123', status: 'queued' }));
        }
        if (req.url.includes('/IncomingPhoneNumbers.json')) return res.end(JSON.stringify({ incoming_phone_numbers: [{ sid: 'PN1', phone_number: '+15550001111' }] }));
        if (req.url.includes('/IncomingPhoneNumbers/PN1.json')) return res.end(JSON.stringify({ phone_number: '+15550001111', voice_url: params.VoiceUrl, status_callback: params.StatusCallback }));
        if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); }
        res.statusCode = 404;
        return res.end('{}');
      });
    });
    await new Promise((r) => fake.listen(0, r));
    fakeBase = `http://127.0.0.1:${fake.address().port}`;
    const app = createApp();
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close(); fake.close();
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
  afterEach(() => { for (const k of KEYS) delete process.env[k]; seen.length = 0; resetCalls(); });

  function twilioEnv() {
    Object.assign(process.env, {
      TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'secret-token', TWILIO_PHONE_NUMBER: '+15550001111',
      TWILIO_API_BASE: fakeBase, PUBLIC_URL: base,
    });
  }
  const post = (p, params, sign = true) => fetch(base + p, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(sign ? { 'X-Twilio-Signature': twilioSignature(process.env.TWILIO_AUTH_TOKEN || '', base + p, params) } : {}),
    },
    body: new URLSearchParams(params).toString(),
  });
  const json = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  it('signs exactly like Twilio (worked example from Twilio security docs)', () => {
    const params = { CallSid: 'CA1234567890ABCDE', Caller: '+12349013030', Digits: '1234', From: '+12349013030', To: '+18005551212' };
    assert.equal(twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', params), '0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  });

  it('normalises Indian mobile numbers', () => {
    assert.equal(toE164('98765 43210'), '+919876543210');
    assert.equal(toE164('09876543210'), '+919876543210');
    assert.equal(toE164('+91 98765-43210'), '+919876543210');
    assert.equal(toE164('919876543210'), '+919876543210');
    assert.equal(toE164('12345'), null);
  });

  it('rejects webhooks without a valid Twilio signature once a token is set', async () => {
    twilioEnv();
    const params = { CallSid: 'CA-sig', From: '+919876543210' };
    assert.equal((await post('/telephony/voice', params, false)).status, 403);
    const forged = await fetch(`${base}/telephony/voice`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': twilioSignature('wrong', `${base}/telephony/voice`, params) },
      body: new URLSearchParams(params).toString(),
    });
    assert.equal(forged.status, 403);
    const ok = await post('/telephony/voice', params);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /<Gather/);
  });

  it('without a token (local simulator) webhooks stay open', async () => {
    assert.equal((await post('/telephony/voice', { CallSid: 'CA-open' }, false)).status, 200);
  });

  it('"Ring my phone" places a Twilio call into the emergency-line flow', async () => {
    twilioEnv();
    const r = await json('/api/phone/ring', { to: '98765 43210' });
    assert.equal(r.status, 201);
    assert.equal(r.body.to, '+919876543210');
    const call = seen.find((x) => x.url.endsWith('/Calls.json'));
    assert.equal(call.params.Url, `${base}/telephony/voice`);
    assert.equal(call.params.StatusCallback, `${base}/telephony/status`);
    assert.equal(call.params.From, '+15550001111');
    assert.equal(call.auth, `Basic ${Buffer.from('AC1:secret-token').toString('base64')}`);
  });

  it('explains the trial limit when the number is not verified', async () => {
    twilioEnv();
    const r = await json('/api/phone/ring', { to: '+919876500000' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /verified/);
  });

  it('refuses to ring without Twilio keys or a public URL', async () => {
    assert.equal((await json('/api/phone/ring', { to: '9876543210' })).status, 503);
    twilioEnv();
    delete process.env.PUBLIC_URL;
    assert.match((await json('/api/phone/ring', { to: '9876543210' })).body.error, /PUBLIC_URL/);
  });

  it('setup points the Twilio number at this server', async () => {
    twilioEnv();
    const r = await json('/api/phone/setup', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.voiceUrl, `${base}/telephony/voice`);
    const s = await fetch(`${base}/api/phone`).then((x) => x.json());
    assert.equal(s.configured, true);
    assert.equal(s.signatureCheck, true);
  });

  it('TELEPHONY_STT=whisper: records each turn, transcribes with Whisper, deletes the recording', async () => {
    twilioEnv();
    Object.assign(process.env, { TELEPHONY_STT: 'whisper', WHISPER_API_KEY: 'wk', WHISPER_API_URL: `${fakeBase}/whisper` });
    await post('/telephony/voice', { CallSid: 'CA-rec', From: '+919876543210' });
    const greet = await (await post('/telephony/lang', { CallSid: 'CA-rec', Digits: '1' })).text();
    assert.match(greet, /<Record action="\/telephony\/recording"/);
    assert.doesNotMatch(greet, /<Gather input="speech"/);

    const turn = await post('/telephony/recording', { CallSid: 'CA-rec', RecordingUrl: `${fakeBase}/rec/RE1`, RecordingSid: 'RE1' });
    assert.equal(turn.status, 200);
    const twiml = await turn.text();
    assert.match(twiml, /<Say/);
    const live = await fetch(`${base}/api/live-calls`).then((x) => x.json());
    const c = live.calls.find((x) => x.id === 'CA-rec');
    assert.equal(c.transcript[0].text, 'Hyderabad side doosre petrol pump ke paas');
    assert.equal(c.sttProvider, 'whisper');
    assert.ok(seen.some((x) => x.method === 'DELETE' && x.url.endsWith('/Recordings/RE1.json')), 'recording deleted from Twilio');
  });

  it('a failed transcription just asks the caller again', async () => {
    twilioEnv();
    Object.assign(process.env, { TELEPHONY_STT: 'whisper', WHISPER_API_KEY: 'wk', WHISPER_API_URL: `${fakeBase}/whisper` });
    await post('/telephony/voice', { CallSid: 'CA-bad', From: '+919876543210' });
    await post('/telephony/lang', { CallSid: 'CA-bad', Digits: '1' });
    const r = await post('/telephony/recording', { CallSid: 'CA-bad', RecordingUrl: `${fakeBase}/rec/MISSING`, RecordingSid: 'RE2' });
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<Record/);
  });
});
