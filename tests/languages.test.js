/**
 * The same emergencies in Hindi, Telugu, Kannada, Tamil and Hindi-English (Part C, item 13):
 * native script and romanised, as speech-to-text or Wispr Flow would type them.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.GEOCODER = 'local';
process.env.THIKANA_IGNORE_CORRIDORS = ''; // the Wipro Gate story needs the Hosur Road corridor

const { createApp } = await import('../server/index.js');
const { parseAnchorClause } = await import('../server/anchorOffset.js');

let srv;
let B;
const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const locate = async (text, lang) => {
  const parsed = await post('/api/parse', { text, lang });
  return post('/api/resolve', { parsed });
};

before(() => {
  srv = createApp().listen(0);
  B = `http://localhost:${srv.address().port}`;
});
after(() => srv?.close());

// "Second petrol pump after the school, towards Bengaluru" on the default flyover.
const RELATIVE = [
  ['hi-IN', 'doosre petrol pump ke baad school ke paas accident hua hai, Bengaluru ki taraf'],
  ['hi-IN', 'दूसरे पेट्रोल पंप के बाद स्कूल के पास एक्सीडेंट हुआ है, बेंगलुरु की तरफ'],
  ['te-IN', 'rendava petrol bunk tarvata school pakkana accident ayyindi, Bengaluru vaipu'],
  ['te-IN', 'రెండవ పెట్రోల్ బంక్ తర్వాత స్కూల్ దగ్గర యాక్సిడెంట్ అయింది, బెంగళూరు వైపు'],
  ['kn-IN', 'ಎರಡನೇ ಪೆಟ್ರೋಲ್ ಬಂಕ್ ನಂತರ ಶಾಲೆಯ ಹತ್ತಿರ ಅಪಘಾತ, ಬೆಂಗಳೂರು ಕಡೆ'],
  ['ta-IN', 'இரண்டாவது பெட்ரோல் பங்க் தாண்டி பள்ளிக்கு அருகில் விபத்து, பெங்களூரு பக்கம்'],
  ['en-IN', 'bhai second petrol pump ke baad school ke paas accident, Bengaluru side, jaldi aao'],
];

// The Wipro Gate story: caller near Wipro Gate, accident just before the toll plaza, towards Bengaluru.
const STORY = [
  ['hi-IN', 'Wipro Gate ke paas hoon, doosri taraf accident hua, toll plaza se thoda pehle, Bengaluru ki taraf'],
  ['kn-IN', 'Wipro Gate hattira idini, toll plaza munche accident aagide, Bengaluru kade'],
  ['ta-IN', 'Wipro Gate pakkathula irukken, toll plaza munnadi accident, Bengaluru pakkam'],
  ['te-IN', 'Wipro Gate daggara unnanu, toll plaza mundu accident ayyindi, Bengaluru vaipu'],
  ['en-IN', "Madam, I'm near Wipro Gate. Accident on the opposite side, just before the toll plaza, towards Bengaluru."],
];

describe('languages: relative landmarks', () => {
  for (const [lang, text] of RELATIVE) {
    it(`${lang}: ${text.slice(0, 40)}…`, async () => {
      const r = await locate(text, lang);
      const lms = r.parsed.landmarks.map((l) => `${l.ordinal || ''}${l.type}:${l.relation || ''}`);
      assert.deepEqual(lms, ['2petrol_pump:after', 'school:near']);
      assert.equal(r.parsed.direction, 'Bengaluru side');
      assert.equal(r.route.corridor.id, 'dr-manmohan-singh-flyover');
    });
  }
});

describe('languages: the Wipro Gate story', () => {
  for (const [lang, text] of STORY) {
    it(`${lang}: ${text.slice(0, 40)}…`, async () => {
      const r = await locate(text, lang);
      assert.equal(r.route.corridor?.id, 'bengaluru-hosur-road');
      assert.equal(r.route.mode, 'anchor_offset');
      assert.equal(r.parsed.direction, 'Silk Board side'); // the Bengaluru end of Hosur Road
      assert.equal(r.candidates[0].name, 'Just before SBI Toll Plaza');
    });
  }

  it('"after … Electronic City side" goes the other way', async () => {
    const r = await locate('Wipro Gate ke paas, toll plaza ke baad accident, Electronic City side', 'hi-IN');
    assert.equal(r.parsed.direction, 'Electronic City side');
    assert.equal(r.candidates[0].name, 'Just after SBI Toll Plaza');
  });

  it('relation words after the landmark, in each language', () => {
    for (const [t, rel] of [['toll plaza se thoda pehle', 'before'], ['toll plaza munche', 'before'], ['toll plaza munnadi', 'before'],
      ['toll plaza mundu', 'before'], ['toll plaza ke baad', 'after'], ['toll plaza tarvata', 'after'], ['toll plaza nantara', 'after']]) {
      assert.equal(parseAnchorClause(t)?.relation, rel, t);
    }
  });
});
