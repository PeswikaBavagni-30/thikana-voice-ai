import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyProviderDefaults, providerSummary } from '../server/providers.js';
import { parseWithOptionalLlm } from '../server/llmParser.js';

describe('provider shortcuts', () => {
  it('GROQ_API_KEY turns on Groq Whisper and the Groq AI helper', () => {
    const env = { GROQ_API_KEY: 'k' };
    applyProviderDefaults(env);
    assert.equal(env.WHISPER_API_URL, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(env.WHISPER_MODEL, 'whisper-large-v3');
    assert.equal(env.LLM_API_URL, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(providerSummary(env).stt, 'api.groq.com');
  });

  it('explicit settings win over the shortcut', () => {
    const env = { GROQ_API_KEY: 'k', WHISPER_API_KEY: 'openai', LLM_API_KEY: 'x', LLM_API_URL: 'https://example.test/v1' };
    applyProviderDefaults(env);
    assert.equal(env.WHISPER_API_KEY, 'openai');
    assert.equal(env.WHISPER_API_URL, undefined);
    assert.equal(env.LLM_API_URL, 'https://example.test/v1');
  });

  it('MAPTILER_KEY sets the tile server; no keys changes nothing', () => {
    const env = { MAPTILER_KEY: 'abc' };
    applyProviderDefaults(env);
    assert.match(env.TILE_URL, /^https:\/\/api\.maptiler\.com\/.+\{z\}\/\{x\}\/\{y\}\.png\?key=abc$/);
    const empty = {};
    applyProviderDefaults(empty);
    assert.deepEqual(empty, {});
    assert.equal(providerSummary(empty).stt, 'browser');
  });
});

describe('AI helper falls back to the phrase rules', () => {
  it('uses the rules (no network) when they understood the sentence', async () => {
    let called = false;
    const r = await parseWithOptionalLlm('second petrol bunk after school', 'en-IN', {
      env: { LLM_API_KEY: 'k' }, fetchFn: async () => { called = true; throw new Error('no'); },
    });
    assert.equal(r.mode, 'rules');
    assert.equal(called, false);
  });

  it('a failed AI call still returns the rules parse', async () => {
    const r = await parseWithOptionalLlm('kuch samajh nahi aa raha', 'hi-IN', {
      env: { LLM_API_KEY: 'k' }, fetchFn: async () => { throw new Error('offline'); },
    });
    assert.equal(r.mode, 'offline');
    assert.ok(Array.isArray(r.parsed.landmarks));
  });
});
