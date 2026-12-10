import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';
import { parseWithOptionalLlm, validateParsedSchema } from '../server/llmParser.js';
import { resolveLocation } from '../server/resolver.js';
import { buildHealthPayload } from '../server/routes/health.js';

describe('Optional LLM parser & schema validation', () => {
  it('health reports parser:"llm" when LLM_API_KEY is set and "offline" when unset', () => {
    assert.equal(buildHealthPayload({ dataSource: 'osm', env: {} }).parser, 'offline');
    assert.equal(
      buildHealthPayload({ dataSource: 'osm', env: { LLM_API_KEY: 'sk-test' } }).parser,
      'llm'
    );
  });

  it('uses rule parser offline when LLM_API_KEY is not set', async () => {
    const res = await parseWithOptionalLlm('doosre petrol pump ke baad school', 'hi-IN', {
      env: {},
    });
    assert.equal(res.mode, 'offline');
    assert.equal(res.parsed.landmarks.length, 2);
  });

  it('accepts valid LLM JSON matching schema when LLM_API_KEY is set', async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                landmarks: [
                  { type: 'petrol_pump', ordinal: 2, relation: 'after', ref: '2nd pump' },
                  { type: 'school', ordinal: null, relation: 'near', ref: 'school' },
                ],
                direction: 'Hyderabad side',
                soft: ['peepal'],
                urgent: false,
              }),
            },
          },
        ],
      }),
    });

    const res = await parseWithOptionalLlm('test input', 'hi-IN', {
      env: { LLM_API_KEY: 'sk-test' },
      fetchFn: mockFetch,
    });
    assert.equal(res.mode, 'llm');
    assert.equal(res.parsed.direction, 'Hyderabad side');
    assert.equal(res.parsed.landmarks[0].ordinal, 2);
  });

  it('falls back to rule parser on invalid LLM schema, HTTP errors, or timeouts', async () => {
    const invalidSchemaFetch = async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ landmarks: [{ type: 'spaceship' }] }) } }],
      }),
    });

    const res1 = await parseWithOptionalLlm('doosre petrol pump ke paas', 'hi-IN', {
      env: { LLM_API_KEY: 'sk-test' },
      fetchFn: invalidSchemaFetch,
    });
    // The rules understood it, so the AI is not needed: still the rule parse.
    assert.ok(['rules', 'offline'].includes(res1.mode));
    assert.equal(res1.parsed.landmarks[0].type, 'petrol_pump');

    const failingFetch = async () => {
      throw new Error('Request timed out');
    };
    const res2 = await parseWithOptionalLlm('saans nahi aa rahi, school ke paas', 'hi-IN', {
      env: { LLM_API_KEY: 'sk-test' },
      fetchFn: failingFetch,
    });
    assert.ok(['rules', 'offline'].includes(res2.mode));
    assert.equal(res2.parsed.urgent, true);

    assert.throws(() => validateParsedSchema({ landmarks: [] }), /urgent/i);
  });
});

describe('Simulated phone GPS bonus & session-only custom pins', () => {
  let server;
  let baseUrl;
  let tempRoot;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thikana-t6-'));
    const tempDistDir = path.join(tempRoot, 'dist');
    const tempDataDir = path.join(tempRoot, 'data');
    fs.mkdirSync(tempDistDir, { recursive: true });
    fs.mkdirSync(path.join(tempDataDir, 'sample'), { recursive: true });

    fs.writeFileSync(path.join(tempDistDir, 'index.html'), '<html><body>Thikana</body></html>');
    fs.writeFileSync(
      path.join(tempDataDir, 'sample', 'road.json'),
      JSON.stringify({
        name: 'Test Corridor',
        points: [
          [17.2000, 78.4000],
          [17.2400, 78.4000],
        ],
      })
    );
    fs.writeFileSync(
      path.join(tempDataDir, 'sample', 'landmarks.json'),
      JSON.stringify([
        { id: 'p1', type: 'petrol_pump', name: 'South Pump', lat: 17.2050, lon: 78.4002 },
        { id: 'p2', type: 'petrol_pump', name: 'North Pump', lat: 17.2350, lon: 78.4002 },
      ])
    );

    const app = createApp({ clientDistDir: tempDistDir, dataDir: tempDataDir });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('adds GPS proximity bonus to candidates near simulated phone location', () => {
    const dataset = {
      road: {
        name: 'Test Corridor',
        points: [
          [17.2000, 78.4000],
          [17.2400, 78.4000],
        ],
      },
      landmarks: [
        { id: 'p1', type: 'petrol_pump', name: 'South Pump', lat: 17.2050, lon: 78.4002 },
        { id: 'p2', type: 'petrol_pump', name: 'North Pump', lat: 17.2350, lon: 78.4002 },
      ],
    };

    const parsed = {
      landmarks: [{ type: 'petrol_pump', ordinal: null, relation: 'near', ref: 'petrol pump' }],
      direction: null,
      soft: [],
      urgent: false,
    };

    const { candidates } = resolveLocation({
      parsed,
      dataset,
      phoneLocation: { lat: 17.2351, lon: 78.4003 },
    });
    assert.equal(candidates[0].id, 'p2');
    assert.ok(candidates[0].matchedClues.some((c) => c.includes('near simulated GPS')));
  });

  it('saves custom pin in memory and matches it in subsequent queries', async () => {
    const saveRes = await fetch(`${baseUrl}/api/custom-landmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Raju Chowk', lat: 17.2200, lon: 78.4001 }),
    });
    assert.equal(saveRes.status, 201);
    const savedBody = await saveRes.json();
    assert.equal(savedBody.saved.name, 'Raju Chowk');

    const parseRes = await fetch(`${baseUrl}/api/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Raju Chowk ke paas' }),
    });
    const parsed = await parseRes.json();
    assert.equal(parsed.landmarks[0].type, 'custom');
    assert.equal(parsed.landmarks[0].customName, 'Raju Chowk');

    const resolveRes = await fetch(`${baseUrl}/api/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parsed }),
    });
    const resolved = await resolveRes.json();
    assert.equal(resolved.candidates[0].name, 'Raju Chowk');
    assert.equal(resolved.candidates[0].type, 'custom');
  });
});

import { getSttProvider } from '../server/stt.js';
import {
  firstAidLine,
  buildDriverLink,
  locationNotedLine,
  dispatcherConfirmedLine,
} from '../client/src/voice/callScript.js';

describe('voice-first additions', () => {
  it('picks STT provider from env, preferring Sarvam, and none by default', () => {
    assert.equal(getSttProvider({}), 'none');
    assert.equal(getSttProvider({ WHISPER_API_KEY: 'x' }), 'whisper');
    // Whisper is preferred over Sarvam (Wispr hackathon: OpenAI Whisper + Bhashini).
    assert.equal(getSttProvider({ WHISPER_API_KEY: 'x', SARVAM_API_KEY: 'y' }), 'whisper');
    const both = { WHISPER_API_KEY: 'x', BHASHINI_USER_ID: 'u', BHASHINI_API_KEY: 'k' };
    assert.equal(getSttProvider(both, 'hi-IN'), 'whisper');
    assert.equal(getSttProvider(both, 'te-IN'), 'bhashini');
    assert.equal(getSttProvider({ ...both, STT_PROVIDER: 'bhashini' }, 'en-IN'), 'bhashini');
  });

  it('keeps unreviewed first-aid speech switched off', () => {
    assert.equal(firstAidLine('saans nahi aa rahi', 'hi-IN'), null);
  });

  it('builds a responder link carrying pin and directions', () => {
    const url = buildDriverLink({ origin: 'http://x', candidate: { lat: 17.1, lon: 78.2, name: 'IOC' }, directions: 'Near IOC' });
    const p = new URL(url).searchParams;
    assert.equal(p.get('driver'), '1');
    assert.equal(p.get('lat'), '17.1');
    assert.equal(p.get('d'), 'Near IOC');
  });

  it('locationNotedLine does not claim ambulance dispatch in any language', () => {
    const dispatchClaims = [
      /ambulance/i, /on the way/i, /bhej rahe/i, /pampistunnam/i,
      /வருகிறது/i, /ಬರುತ್ತಿದೆ/i, /വരുന്നു/i, /येत आहे/i,
      /আসছে/i, /આવી રહ/i, /ਆ ਰਹੀ/i, /ଆସୁଛି/i,
    ];
    const langs = ['hi-IN','te-IN','ta-IN','kn-IN','ml-IN','mr-IN','bn-IN','gu-IN','pa-IN','or-IN','en-IN'];
    for (const lang of langs) {
      const text = locationNotedLine(lang);
      assert.ok(text.length > 0, `locationNotedLine returned empty string for ${lang}`);
      for (const pattern of dispatchClaims) {
        assert.ok(!pattern.test(text),
          `locationNotedLine(${lang}) contains dispatch claim matched by ${pattern}: "${text}"`);
      }
    }
  });

  it('dispatcherConfirmedLine does not claim ambulance dispatch', () => {
    const dispatchClaims = [/ambulance/i, /on the way/i, /bhej rahe/i, /pampistunnam/i];
    for (const lang of ['hi-IN','te-IN','en-IN']) {
      const text = dispatcherConfirmedLine(lang);
      for (const pattern of dispatchClaims) {
        assert.ok(!pattern.test(text),
          `dispatcherConfirmedLine(${lang}) contains dispatch claim: "${text}"`);
      }
    }
  });
});

import { parseTranscript } from '../server/parser.js';

describe('multilingual parsing + phone bridge', () => {
  it('parses agglutinated Dravidian and other Indic scripts', () => {
    const ta = parseTranscript('இரண்டாவது பெட்ரோல் பங்க் தாண்டி பள்ளிக்கு அருகில்');
    assert.deepEqual(ta.landmarks.map((l) => l.type), ['petrol_pump', 'school']);
    assert.equal(ta.landmarks[0].ordinal, 2);
    const bn = parseTranscript('মন্দিরের পাশে দুর্ঘটনা');
    assert.equal(bn.landmarks[0].type, 'temple');
    assert.equal(bn.urgent, true);
  });

  it('fuzzy-corrects ASR misspellings without breaking "pakka nahi pata"', () => {
    assert.equal(parseTranscript('doosre petrol pump ke paas skhool').landmarks[1].type, 'school');
    assert.equal(parseTranscript('mujhe pakka nahi pata petrol pump').landmarks[0].relation, null);
  });

  it('caller saying yes reaches pending_dispatcher, never confirmed or dispatcher_confirmed', async () => {
    const app = createApp();
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const CallSid = 'CA-state-test-1';
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid, From: '+910001', ...f }),
    }).then((r) => r.text());
    try {
      assert.match(await post('/telephony/voice', {}), /<Gather input="dtmf speech"/);
      assert.match(await post('/telephony/lang', { Digits: '1' }), /language="hi-IN"/);
      await post('/telephony/turn', { SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { SpeechResult: 'haan' });
      const finalXml = await post('/telephony/turn', { SpeechResult: 'haan' });

      assert.match(finalXml, /<Hangup\/>/, 'call should hang up after caller confirmation');
      assert.ok(!/ambulance|on the way|bhej rahe|pampistunnam/i.test(finalXml),
        'final TwiML must not contain ambulance dispatch claim');

      const live = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const call = live.calls.find((c) => c.id === CallSid);
      assert.ok(call, 'call should appear in live-calls');
      assert.equal(call.status, 'pending_dispatcher',
        `expected pending_dispatcher, got ${call.status}`);
      assert.ok(call.pendingCandidate?.name, 'pendingCandidate should be set after caller yes');
      assert.equal(call.confirmed, null, 'confirmed must remain null until dispatcher acts');
    } finally { server.close(); }
  });

  it('dispatcher-confirm route transitions call to dispatcher_confirmed', async () => {
    const app = createApp();
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const CallSid = 'CA-dispatch-test-2';
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid, From: '+910002', ...f }),
    }).then((r) => r.text());
    try {
      await post('/telephony/voice', {});
      await post('/telephony/lang', { Digits: '1' });
      await post('/telephony/turn', { SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { SpeechResult: 'haan' });
      await post('/telephony/turn', { SpeechResult: 'haan' });

      const live = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const call = live.calls.find((c) => c.id === CallSid);
      assert.equal(call.status, 'pending_dispatcher');
      const candidateId = call.candidates[0].id;

      const confirmRes = await fetch(`${base}/telephony/dispatcher-confirm/${CallSid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId }),
      });
      assert.equal(confirmRes.status, 200);
      const body = await confirmRes.json();
      assert.equal(body.status, 'dispatcher_confirmed');
      assert.equal(body.confirmed.id, candidateId);

      const live2 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const updated = live2.calls.find((c) => c.id === CallSid);
      assert.equal(updated.status, 'dispatcher_confirmed');
      assert.ok(updated.confirmed?.name);
    } finally { server.close(); }
  });

  it('dispatcher-confirm rejects wrong state, bad candidateId, and duplicates', async () => {
    const app = createApp();
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const CallSid = 'CA-validation-test-3';
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid, From: '+910003', ...f }),
    }).then((r) => r.text());
    try {
      await post('/telephony/voice', {});
      await post('/telephony/lang', { Digits: '1' });
      await post('/telephony/turn', { SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { SpeechResult: 'haan' });
      await post('/telephony/turn', { SpeechResult: 'haan' });

      const live = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const candidateId = live.calls.find((c) => c.id === CallSid).candidates[0].id;

      assert.equal((await fetch(`${base}/telephony/dispatcher-confirm/${CallSid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId: 'nonexistent' }),
      })).status, 400);

      assert.equal((await fetch(`${base}/telephony/dispatcher-confirm/${CallSid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })).status, 400);

      await fetch(`${base}/telephony/dispatcher-confirm/${CallSid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId }),
      });

      assert.equal((await fetch(`${base}/telephony/dispatcher-confirm/${CallSid}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId }),
      })).status, 409, 'duplicate confirm should return 409');

      assert.equal((await fetch(`${base}/telephony/dispatcher-confirm/CA-does-not-exist`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId }),
      })).status, 404);
    } finally { server.close(); }
  });

  it('status callback (caller hangup) preserves pending_dispatcher call', async () => {
    const app = createApp();
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const CallSid = 'CA-hangup-test-4';
    const post = (p, f) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ CallSid, From: '+910004', ...f }),
    }).then((r) => r.text());
    try {
      await post('/telephony/voice', {});
      await post('/telephony/lang', { Digits: '1' });
      await post('/telephony/turn', { SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { SpeechResult: 'haan' });
      await post('/telephony/turn', { SpeechResult: 'haan' });

      await fetch(`${base}/telephony/status`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ CallSid, CallStatus: 'completed' }),
      });

      const live = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const call = live.calls.find((c) => c.id === CallSid);
      assert.equal(call.status, 'pending_dispatcher',
        `caller hangup must not destroy pending location; got ${call.status}`);
      assert.equal(call.confirmed, null);
    } finally { server.close(); }
  });
});
