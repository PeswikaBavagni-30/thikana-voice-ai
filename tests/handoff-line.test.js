import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server/index.js';

describe('Closing line matches the call outcome', () => {
  let server;
  let base;
  const post = (p, f) => fetch(base + p, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ CallSid: 'CA-handoff', From: '+910001', ...f }),
  }).then((r) => r.text());

  before(async () => {
    const app = createApp();
    server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  it('hands off to a dispatcher without claiming the location was noted', async () => {
    await post('/telephony/voice', {});
    await post('/telephony/lang', { Digits: '0' }); // English
    let xml = '';
    for (let i = 0; i < 9 && !xml.includes('<Hangup/>'); i += 1) {
      xml = await post('/telephony/turn', { SpeechResult: 'umm hello' });
    }
    assert.match(xml, /<Hangup\/>/);
    assert.match(xml, /could not confirm your location/i);
    assert.doesNotMatch(xml, /has been noted/i);
    const call = (await fetch(`${base}/api/live-calls`).then((r) => r.json())).calls.find((c) => c.id === 'CA-handoff');
    assert.equal(call.status, 'needs_dispatcher');
  });
});
