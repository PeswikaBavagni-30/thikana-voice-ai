import test from 'node:test';
import assert from 'node:assert/strict';
import { createJob, resetDispatch } from '../server/dispatch.js';

test('an estimated spot just after a known landmark can be dispatched; far away or unknown cannot', () => {
  resetDispatch();
  const lm = { id: 'way/1', name: 'SBI Toll Plaza', type: 'toll', lat: 12.8454, lon: 77.6656 };
  const dataset = { landmarks: [lm] };
  const dest = (lat, lon, id = 'offset:way/1:after:A') => ({ id, name: 'Just after SBI Toll Plaza', lat, lon, radiusMeters: 150 });
  const ok = createJob({ unitId: 'BLR-EC-01', destination: dest(lm.lat + 0.0013, lm.lon) }, dataset);
  assert.ok(ok.job, JSON.stringify(ok));
  assert.equal(ok.job.destination.type, 'estimated_spot');
  assert.equal(ok.job.destination.name, 'Just after SBI Toll Plaza');
  assert.ok(createJob({ unitId: 'BLR-SB-02', destination: dest(lm.lat + 0.05, lm.lon) }, dataset).error, 'too far from the landmark');
  assert.ok(createJob({ unitId: 'BLR-SB-02', destination: dest(lm.lat, lm.lon, 'offset:nope:after:A') }, dataset).error, 'unknown landmark');
  resetDispatch();
});
