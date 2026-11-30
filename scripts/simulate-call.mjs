#!/usr/bin/env node
/**
 * Simulates a real phone call hitting the telephony bridge, exactly as Twilio
 * would (form-encoded webhooks with SpeechResult). Watch it appear live in the
 * dispatcher's "Live phone calls" panel.
 *
 *   npm run simulate-call                         -> Tamil accident call
 *   npm run simulate-call -- hindi                -> Hindi breathing emergency
 *   npm run simulate-call -- kannada http://localhost:3001
 */
const SCENARIOS = {
  tamil: {
    digit: '3',
    from: '+91 98xxxx1203',
    says: ['விபத்து நடந்தது, ஹைதராபாத் பக்கம் இரண்டாவது பெட்ரோல் பங்க் அருகில்', 'ஆமாம்', 'ஆமாம்', 'ஆமாம்'],
  },
  hindi: {
    digit: '1',
    from: '+91 97xxxx4410',
    says: ['saans nahi aa rahi, Hyderabad side doosre petrol pump ke paas', 'haan', 'haan', 'haan'],
  },
  kannada: {
    digit: '4',
    from: '+91 99xxxx7781',
    says: ['ಬೆಂಗಳೂರು ಕಡೆ ಎರಡನೇ ಪೆಟ್ರೋಲ್ ಬಂಕ್ ಹತ್ತಿರ ಅಪಘಾತ', 'ಹೌದು', 'ಹೌದು', 'ಹೌದು'],
  },
  telugu: {
    digit: '2',
    from: '+91 90xxxx2290',
    says: ['Bengaluru vaipu moodo petrol bunk daggara accident ayindi', 'avunu', 'avunu', 'avunu'],
  },
};

const name = process.argv.find((a) => SCENARIOS[a]) || 'tamil';
const base = process.argv.find((a) => a.startsWith('http')) || 'http://localhost:3000';
const sc = SCENARIOS[name];
const CallSid = `CA-sim-${Date.now()}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(path, fields) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ CallSid, From: sc.from, ...fields }),
  });
  const xml = await res.text();
  const spoken = [...xml.matchAll(/<Say[^>]*>([\s\S]*?)<\/Say>/g)].map((m) => m[1]).join(' ');
  return { xml, spoken: spoken.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') };
}

console.log(`\n📞 Simulated ${name} call ${sc.from} -> ${base}\n`);
let r = await post('/telephony/voice', {});
console.log(`🤖 ${r.spoken}`);
console.log(`👤 [presses ${sc.digit}]`);
r = await post('/telephony/lang', { Digits: sc.digit });
console.log(`🤖 ${r.spoken}`);

for (const utterance of sc.says) {
  await wait(1500);
  console.log(`👤 ${utterance}`);
  r = await post('/telephony/turn', { SpeechResult: utterance, Confidence: '0.9' });
  console.log(`🤖 ${r.spoken}`);
  if (r.xml.includes('<Hangup/>')) break;
}
console.log('\n✅ Call ended. Check the dispatcher screen -> "Live phone calls".\n');
