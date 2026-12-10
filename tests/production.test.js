import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyProductionDefaults, checkProductionConfig, isProduction } from '../server/production.js';

const good = {
  NODE_ENV: 'production',
  AUTH_SECRET: 'x'.repeat(40),
  DISPATCHER_PIN: '482913',
  DRIVER_PIN: '771204',
  ADMIN_PIN: '905531',
  DATABASE_URL: 'postgresql://u:p@host/db?sslmode=require',
};

describe('production safety', () => {
  it('local runs are untouched', () => {
    const env = {};
    assert.equal(isProduction(env), false);
    assert.equal(applyProductionDefaults(env), false);
    assert.deepEqual(env, {});
    assert.deepEqual(checkProductionConfig(env), { fatal: [], warnings: [] });
  });

  it('production turns logins on and keeps place names local; Render URL becomes PUBLIC_URL', () => {
    const env = { RENDER: 'true', RENDER_EXTERNAL_URL: 'https://thikana.onrender.com' };
    applyProductionDefaults(env);
    assert.equal(env.AUTH_ENABLED, 'true');
    assert.equal(env.GEOCODER, 'auto');
    assert.equal(env.PUBLIC_URL, 'https://thikana.onrender.com');
  });

  it('a safe configuration passes', () => {
    const env = { ...good };
    applyProductionDefaults(env);
    assert.deepEqual(checkProductionConfig(env).fatal, []);
  });

  it('refuses a missing secret, demo PINs and short PINs', () => {
    const env = { ...good, AUTH_SECRET: '', DISPATCHER_PIN: '1122', DRIVER_PIN: '12345' };
    delete env.ADMIN_PIN;
    applyProductionDefaults(env);
    const { fatal } = checkProductionConfig(env);
    assert.ok(fatal.some((f) => /AUTH_SECRET/.test(f)));
    assert.ok(fatal.some((f) => /DISPATCHER_PIN is a demo PIN/.test(f)));
    assert.ok(fatal.some((f) => /DRIVER_PIN must be at least 6 digits/.test(f)));
    assert.ok(fatal.some((f) => /ADMIN_PIN is not set/.test(f)));
  });

  it('warns (but starts) without a database', () => {
    const env = { ...good, DATABASE_URL: '' };
    applyProductionDefaults(env);
    const r = checkProductionConfig(env);
    assert.deepEqual(r.fatal, []);
    assert.ok(r.warnings.some((w) => /DATABASE_URL/.test(w)));
  });
});
