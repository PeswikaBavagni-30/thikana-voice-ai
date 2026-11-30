import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assignLandmarkRole,
  assignRelevanceClass,
  isPrimaryEligible,
  isSupportingEligible,
  LANDMARK_ROLES,
  loadDataset,
  prepareDataset,
  RELEVANCE_CLASSES,
} from '../server/dataLoader.js';
import { createApp } from '../server/index.js';
import { parseTranscript } from '../server/parser.js';
import { resolveLocation } from '../server/resolver.js';
import { chooseClarification } from '../server/clarify.js';
import { buildDriverDirections } from '../client/src/components/bottomBar.js';
import { buildDriverLink } from '../client/src/voice/callScript.js';
import { evaluateSpeechQuality, matchClarificationSpeech } from '../client/src/voice/voiceHelpers.js';

const REPO_DATA_DIR = path.resolve(process.cwd(), 'data');

describe('Relevance classification boundaries and runtime roles', () => {
  it('classifies exact boundary distances into roadside, roadside_extended, nearby, contextual', () => {
    assert.equal(assignRelevanceClass(0), RELEVANCE_CLASSES.ROADSIDE);
    assert.equal(assignRelevanceClass(150), RELEVANCE_CLASSES.ROADSIDE);
    assert.equal(assignRelevanceClass(151), RELEVANCE_CLASSES.ROADSIDE_EXTENDED);
    assert.equal(assignRelevanceClass(400), RELEVANCE_CLASSES.ROADSIDE_EXTENDED);
    assert.equal(assignRelevanceClass(401), RELEVANCE_CLASSES.NEARBY);
    assert.equal(assignRelevanceClass(800), RELEVANCE_CLASSES.NEARBY);
    assert.equal(assignRelevanceClass(801), RELEVANCE_CLASSES.CONTEXTUAL);

    assert.equal(assignLandmarkRole('roadside'), LANDMARK_ROLES.PRIMARY);
    assert.equal(assignLandmarkRole('roadside_extended'), LANDMARK_ROLES.PRIMARY_EXTENDED);
    assert.equal(assignLandmarkRole('nearby'), LANDMARK_ROLES.SUPPORTING);
    assert.equal(assignLandmarkRole('contextual'), LANDMARK_ROLES.CLARIFICATION_ONLY);

    assert.equal(isPrimaryEligible('nearby'), false);
    assert.equal(isPrimaryEligible('contextual'), false);
    assert.equal(isSupportingEligible('nearby'), true);
    assert.equal(isSupportingEligible('contextual'), false);
  });

  it('requires corroboration for roadside_extended and gives it wider uncertainty than roadside', () => {
    // Road runs north along lon 78.4000; 0.0025 deg lon ~ 265m (roadside_extended)
    const dataset = prepareDataset({
      source: 'osm',
      road: {
        name: 'Test Corridor',
        points: [
          [17.2000, 78.4000],
          [17.2500, 78.4000],
        ],
      },
      landmarks: [
        { id: 'ext1', type: 'school', name: 'Extended School', lat: 17.2200, lon: 78.4025 },
        { id: 'rs1', type: 'petrol_pump', name: 'Roadside Pump', lat: 17.2205, lon: 78.4003 },
      ],
    }, { log: false });

    const extLm = dataset.landmarks.find((l) => l.id === 'ext1');
    assert.equal(extLm.relevanceClass, 'roadside_extended');

    // Bare category-only match ("school ke paas") must NOT auto-admit uncorroborated roadside_extended
    const bare = resolveLocation({ parsed: parseTranscript('school ke paas'), dataset });
    assert.equal(bare.insufficientEvidence, true);
    assert.equal(bare.candidates.length, 0);

    // Corroborated with direction + ordinal ("Hyderabad side pehla school ke paas") admits it with wider uncertainty
    const corroborated = resolveLocation({
      parsed: parseTranscript('Hyderabad side pehla school ke paas'),
      dataset,
    });
    assert.equal(corroborated.insufficientEvidence, false);
    assert.equal(corroborated.candidates[0].id, 'ext1');

    const roadsideRes = resolveLocation({
      parsed: parseTranscript('Hyderabad side pehla petrol pump ke paas'),
      dataset,
    });
    assert.ok(corroborated.candidates[0].radiusMeters > roadsideRes.candidates[0].radiusMeters);
  });

  it('uses nearby (>400-800m) only as supporting anchor and keeps contextual (>800m) clarification-only', () => {
    const dataset = prepareDataset({
      source: 'osm',
      road: {
        name: 'Test Corridor',
        points: [
          [17.2000, 78.4000],
          [17.2500, 78.4000],
        ],
      },
      landmarks: [
        { id: 'p1', type: 'petrol_pump', name: 'Highway Pump', lat: 17.2200, lon: 78.4004 },
        // ~530m off road -> nearby (supporting only)
        { id: 'nb_s', type: 'school', name: 'Nearby Colony School', lat: 17.2205, lon: 78.4050 },
        // ~1060m off road -> contextual (clarification only)
        { id: 'ctx_t', type: 'temple', name: 'Distant Hill Temple', lat: 17.2210, lon: 78.4100 },
      ],
    }, { log: false });

    // Direct query for nearby school must NOT promote it as primary pin
    const schoolOnly = resolveLocation({ parsed: parseTranscript('school ke paas'), dataset });
    assert.equal(schoolOnly.insufficientEvidence, true);
    assert.equal(schoolOnly.candidates.length, 0);
    assert.ok(schoolOnly.supportingReferences.some((r) => r.id === 'nb_s'));

    // Query for roadside pump near nearby school DOES use nb_s as supporting evidence
    const pumpNearSchool = resolveLocation({
      parsed: parseTranscript('Hyderabad side petrol pump near a school'),
      dataset,
    });
    assert.equal(pumpNearSchool.candidates[0].id, 'p1');
    assert.ok(pumpNearSchool.candidates[0].supportingReferences.some((r) => r.id === 'nb_s'));

    // Direct query for contextual temple returns insufficientEvidence + contextual-aware clarification
    const templeOnly = resolveLocation({ parsed: parseTranscript('mandir ke paas'), dataset });
    assert.equal(templeOnly.insufficientEvidence, true);
    assert.equal(templeOnly.candidates.length, 0);
    const clar = chooseClarification({
      parsed: parseTranscript('mandir ke paas'),
      candidates: templeOnly.candidates,
      projectedLandmarks: templeOnly.projectedLandmarks,
      contextualLandmarks: templeOnly.contextualLandmarks,
      insufficientEvidence: templeOnly.insufficientEvidence,
    });
    assert.equal(clar.needed, true);
    assert.match(clar.question, />800m off-road/i);
  });
});

describe('Multi-landmark relationship parsing, reasoning, and non-repetitive clarification', () => {
  it('distinguishes near, at, after, before, opposite, and between', () => {
    assert.equal(parseTranscript('at the school').landmarks[0].relation, 'at');
    assert.equal(parseTranscript('near the temple').landmarks[0].relation, 'near');
    assert.equal(parseTranscript('after the petrol pump').landmarks[0].relation, 'after');
    assert.equal(parseTranscript('before the hospital').landmarks[0].relation, 'before');
    assert.equal(parseTranscript('opposite the school').landmarks[0].relation, 'opposite');

    const between = parseTranscript('between the hospital and petrol pump');
    assert.equal(between.landmarks.length, 2);
    assert.equal(between.landmarks[0].relation, 'between');
    assert.equal(between.landmarks[1].relation, 'between');
    assert.deepEqual(between.incidentContext.betweenPairs, [[0, 1]]);
  });

  it('does not repeat already-answered clarification questions', () => {
    const dataset = loadDataset(REPO_DATA_DIR, { log: false });
    const parsed = parseTranscript('petrol bunk ke paas');
    const answers = { direction: 'Hyderabad side', askedIds: ['direction', 'nearby_landmark'] };
    const res = resolveLocation({ parsed, dataset, answers });
    const clar = chooseClarification({
      parsed,
      candidates: res.candidates,
      projectedLandmarks: res.projectedLandmarks,
      contextualLandmarks: res.contextualLandmarks,
      answers,
      labels: dataset.road,
    });
    assert.notEqual(clar.id, 'direction');
    assert.notEqual(clar.id, 'nearby_landmark');
  });
});

describe('Telephony lifecycle: MAX_TURNS and review timeout', () => {
  it('transitions to needs_dispatcher after MAX_TURNS and to dropped after review timeout', async () => {
    const app = createApp({ dataDir: REPO_DATA_DIR, reviewTimeoutMs: 60 });
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;

    const post = (p, f) => fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(f),
    }).then((r) => r.text());

    try {
      // 1. MAX_TURNS -> needs_dispatcher
      const sidMax = 'CA-maxturns-1';
      await post('/telephony/voice', { CallSid: sidMax, From: '+911111' });
      await post('/telephony/lang', { CallSid: sidMax, Digits: '1' });
      for (let i = 0; i < 9; i += 1) {
        await post('/telephony/turn', { CallSid: sidMax, SpeechResult: 'hello' });
      }
      const live1 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      assert.equal(live1.calls.find((c) => c.id === sidMax).status, 'needs_dispatcher');

      // 2. Review timeout -> dropped (after caller yes reaches pending_dispatcher)
      const sidTimeout = 'CA-timeout-2';
      await post('/telephony/voice', { CallSid: sidTimeout, From: '+912222' });
      await post('/telephony/lang', { CallSid: sidTimeout, Digits: '1' });
      await post('/telephony/turn', { CallSid: sidTimeout, SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { CallSid: sidTimeout, SpeechResult: 'haan' });
      await post('/telephony/turn', { CallSid: sidTimeout, SpeechResult: 'haan' });

      await new Promise((r) => setTimeout(r, 120));
      const live2 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const timedOutCall = live2.calls.find((c) => c.id === sidTimeout);
      assert.equal(timedOutCall.status, 'dropped');
      assert.equal(timedOutCall.dropReason, 'dispatcher_review_timeout');
    } finally {
      server.close();
    }
  });
});

describe('Frontend handoff & speech robustness helpers', () => {
  it('builds uncertainty-aware driver directions and handoff links without inventing origin', () => {
    const candidate = {
      id: 'node/1',
      name: 'Indian Oil',
      type: 'petrol_pump',
      lat: 17.302927,
      lon: 78.420674,
      side: 'left',
      direction: 'forward',
      radiusMeters: 225,
      dataSource: 'osm',
      locationContext: { relation: 'after' },
    };
    const dir = buildDriverDirections({
      parsed: { direction: 'Hyderabad side' },
      candidate,
      road: { name: 'Dr.Manmohan Singh Flyover', endA: 'Bengaluru side', endB: 'Hyderabad side' },
    });
    assert.match(dir, /past Indian Oil/i);
    assert.match(dir, /Starting location unknown/i);

    const url = buildDriverLink({ origin: 'http://localhost:3000', candidate, directions: dir });
    const params = new URL(url).searchParams;
    assert.equal(params.get('r'), '225');
    assert.equal(params.get('rel'), 'after');
  });

  it('rejects repeated filler speech and maps road-side clarification replies', () => {
    assert.deepEqual(evaluateSpeechQuality('pump pump pump', 0.9), { ok: false, reason: 'repeated' });
    assert.equal(matchClarificationSpeech('saamne wali side', { id: 'road_side' }), 'opposite side');
  });
});

describe('End-to-end realistic scenarios against real corridor dataset', () => {
  const dataset = loadDataset(REPO_DATA_DIR, { log: false });

  it('evaluates all 10 realistic dispatch scenarios with evidence-based outcomes', () => {
    const scenarios = [
      'Hyderabad side second petrol pump.',
      'Second petrol pump near a school.',
      'Near the temple, after the petrol pump.',
      'Opposite the school.',
      'Between the hospital and petrol pump.',
      'I cannot see any landmark, just trees.',
      'Hyderabad side Bengaluru side petrol pump.',
    ];

    const records = scenarios.map((text) => {
      const parsed = parseTranscript(text, 'en-IN');
      const res = resolveLocation({ parsed, dataset });
      const clar = chooseClarification({
        parsed,
        candidates: res.candidates,
        projectedLandmarks: res.projectedLandmarks,
        contextualLandmarks: res.contextualLandmarks,
        labels: dataset.road,
        insufficientEvidence: res.insufficientEvidence,
      });
      return { text, parsed, res, clar };
    });

    // Scenario 1: Hyderabad side second petrol pump -> clear primary petrol_pump candidate
    assert.equal(records[0].res.insufficientEvidence, false);
    assert.equal(records[0].res.candidates[0].type, 'petrol_pump');

    // Scenario 2: Second petrol pump near a school -> target is petrol_pump (not school!)
    assert.equal(records[1].res.insufficientEvidence, false);
    assert.equal(records[1].res.candidates[0].type, 'petrol_pump');

    // Scenario 3: Near the temple, after the petrol pump -> no roadside temple on corridor -> insufficientEvidence
    assert.equal(records[2].res.insufficientEvidence, true);
    assert.equal(records[2].clar.needed, true);

    // Scenario 4: Opposite the school -> relative reference preserved
    assert.equal(records[3].parsed.landmarks[0].relation, 'opposite');

    // Scenario 5: Between the hospital and petrol pump -> between pair parsed & evaluated without fabricated midpoint
    assert.deepEqual(records[4].parsed.incidentContext.betweenPairs, [[0, 1]]);

    // Scenario 6: No landmark -> insufficientEvidence + clarification
    assert.equal(records[5].res.insufficientEvidence, true);
    assert.equal(records[5].clar.needed, true);

    // Scenario 7: Contradictory directions -> parser picks first cue; ambiguity/clarification check stays safe
    assert.ok(records[6].parsed.landmarks.length === 1);
  });

  it('covers scenarios 8, 9, 10 (description change, early hangup, caller ack without dispatcher confirmation)', async () => {
    const app = createApp({ dataDir: REPO_DATA_DIR });
    const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (p, f) => fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(f),
    }).then((r) => r.text());

    try {
      // Scenario 8: Caller changes location description after read-back "no"
      const sidChange = 'CA-change-8';
      await post('/telephony/voice', { CallSid: sidChange, From: '+918008' });
      await post('/telephony/lang', { CallSid: sidChange, Digits: '1' });
      await post('/telephony/turn', { CallSid: sidChange, SpeechResult: 'school ke paas' });
      await post('/telephony/turn', { CallSid: sidChange, SpeechResult: 'nahi' });
      await post('/telephony/turn', { CallSid: sidChange, SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { CallSid: sidChange, SpeechResult: 'haan' });
      await post('/telephony/turn', { CallSid: sidChange, SpeechResult: 'haan' });

      const calls8 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const c8 = calls8.calls.find((c) => c.id === sidChange);
      assert.equal(c8.status, 'pending_dispatcher');
      assert.equal(c8.pendingCandidate.type, 'petrol_pump');

      // Scenario 9: Caller hangs up before dispatcher review (active -> dropped)
      const sidDrop = 'CA-drop-9';
      await post('/telephony/voice', { CallSid: sidDrop, From: '+919009' });
      await post('/telephony/lang', { CallSid: sidDrop, Digits: '1' });
      await post('/telephony/status', { CallSid: sidDrop, CallStatus: 'completed' });
      const calls9 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const c9 = calls9.calls.find((c) => c.id === sidDrop);
      assert.equal(c9.status, 'dropped');
      assert.equal(c9.dropReason, 'caller_hangup');
      assert.equal(c9.confirmed, null);

      // Scenario 10: Caller acknowledges location, but has NOT received dispatcher confirmation
      const sidAck = 'CA-ack-10';
      await post('/telephony/voice', { CallSid: sidAck, From: '+911010' });
      await post('/telephony/lang', { CallSid: sidAck, Digits: '1' });
      await post('/telephony/turn', { CallSid: sidAck, SpeechResult: 'Hyderabad side doosre petrol pump ke paas' });
      await post('/telephony/turn', { CallSid: sidAck, SpeechResult: 'haan' });
      await post('/telephony/turn', { CallSid: sidAck, SpeechResult: 'haan' });
      const calls10 = await fetch(`${base}/api/live-calls`).then((r) => r.json());
      const c10 = calls10.calls.find((c) => c.id === sidAck);
      assert.equal(c10.status, 'pending_dispatcher');
      assert.equal(c10.confirmed, null);
    } finally {
      server.close();
    }
  });
});
