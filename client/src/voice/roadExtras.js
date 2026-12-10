/**
 * Road-specific extra questions on the phone call (after the direction step, at most 2):
 * the question in the caller's language, reading the answer, and the read-back phrase.
 * The road situations come from POST /api/road-extras (server/roadExtras.js).
 */
const Q = {
  flyover: {
    'en-IN': 'Is the accident on the flyover, or on the road below it?',
    'te-IN': 'Accident flyover meeda jarigindaa, leka flyover kindha unna road meedaa?',
    'hi-IN': 'Accident flyover ke upar hua hai, ya uske neeche wali sadak par?',
    'kn-IN': 'ಅಪಘಾತ ಫ್ಲೈಓವರ್ ಮೇಲೆ ಆಗಿದೆಯಾ, ಅಥವಾ ಅದರ ಕೆಳಗಿನ ರಸ್ತೆಯಲ್ಲಾ?',
    'ta-IN': 'விபத்து மேம்பாலத்தின் மேலா, அல்லது அதன் கீழே உள்ள சாலையிலா?',
  },
  underpass: {
    'en-IN': 'Is the accident inside the underpass, or on the road above it?',
    'te-IN': 'Accident underpass lopala jarigindaa, leka daani paina road meedaa?',
    'hi-IN': 'Accident underpass ke andar hua hai, ya upar wali sadak par?',
    'kn-IN': 'ಅಪಘಾತ ಅಂಡರ್‌ಪಾಸ್ ಒಳಗೆ ಆಗಿದೆಯಾ, ಅಥವಾ ಮೇಲಿನ ರಸ್ತೆಯಲ್ಲಾ?',
    'ta-IN': 'விபத்து சுரங்கப்பாதைக்குள்ளா, அல்லது மேலே உள்ள சாலையிலா?',
  },
  toll: {
    'en-IN': 'Is it before the toll booths, or after crossing them?',
    'te-IN': 'Toll booths ki mundu jarigindaa, leka toll daatina taruvataa?',
    'hi-IN': 'Toll booth se pehle hua hai, ya toll paar karne ke baad?',
    'kn-IN': 'ಟೋಲ್ ಬೂತ್‌ಗಿಂತ ಮುಂಚೆಯಾ, ಅಥವಾ ಟೋಲ್ ದಾಟಿದ ನಂತರವಾ?',
    'ta-IN': 'சுங்கச்சாவடிக்கு முன்பா, அல்லது அதைக் கடந்த பிறகா?',
  },
  junction: {
    'en-IN': 'At {name}, which road were the vehicles coming from?',
    'te-IN': '{name} daggara, vaahanaalu e road nunchi vastunnaayi?',
    'hi-IN': '{name} par gaadiyan kis sadak se aa rahi thi?',
    'kn-IN': '{name} ಬಳಿ, ವಾಹನಗಳು ಯಾವ ರಸ್ತೆಯಿಂದ ಬರುತ್ತಿದ್ದವು?',
    'ta-IN': '{name} அருகில், வாகனங்கள் எந்தச் சாலையிலிருந்து வந்தன?',
  },
};

/** Already said in the call: do not ask again. */
const SAID = {
  flyover: /\b((on|below|under|beneath|on top of|top of) the (flyover|bridge)|flyover (meeda|kindha|paina|ke upar|ke neeche|mele|kelage)|service road)\b/i,
  underpass: /\b(underpass|tunnel|inside|above|andar|lopala)\b/i,
  toll: /\b(before the toll|after the toll|crossed the toll|crossing the toll|toll (ki )?(mundu|tarvata|taruvata)|toll (se )?(pehle|baad))\b/i,
  junction: /\b(coming from|came from|from the .* side|nunchi vast|se aa rah)\b/i,
};

export function extraQuestion(extra, lang = 'en-IN') {
  const set = Q[extra.type];
  if (!set) return null;
  return (set[lang] || set['en-IN']).replace('{name}', extra.name || 'the junction');
}

export function alreadySaid(extra, text) {
  return Boolean(SAID[extra.type]?.test(text));
}

const DONT_KNOW = /\b(don'?t know|not sure|no idea|teliyadu|telidu|pata nahi|maloom nahi|gottilla|theriyala|theriyadhu)\b/i;

/** The caller's answer → a short value, or null when they do not know. */
export function readExtraAnswer(extra, text) {
  const t = String(text || '');
  if (DONT_KNOW.test(t)) return null;
  if (extra.type === 'flyover') {
    if (/\b(below|under|underneath|down|service|neeche|niche|kindha|kinda|kelage|keezh)\b|కింద|नीचे|ಕೆಳಗ|கீழ/i.test(t)) return 'below';
    if (/\b(on the flyover|on top|above|up|upar|meeda|paina|mele|mela|flyover)\b|మీద|ऊपर|ಮೇಲೆ|மேல/i.test(t)) return 'on';
  } else if (extra.type === 'underpass') {
    if (/\b(inside|in the underpass|andar|lopala|olage|ulle)\b/i.test(t)) return 'inside';
    if (/\b(above|on top|upar|paina|meeda|mele|mela)\b/i.test(t)) return 'above';
  } else if (extra.type === 'toll') {
    if (/\b(before|mundu|munde|pehle|munche|munnadi)\b|ముందు|पहले|ಮುಂಚೆ|முன்/i.test(t)) return 'before';
    if (/\b(after|crossed|crossing|past|tarvata|taruvata|daatina|baad|nantara|piragu|kadandha)\b|తర్వాత|बाद|ನಂತರ|பிறகு/i.test(t)) return 'after';
  } else if (extra.type === 'junction') {
    const arm = (extra.arms || []).find((a) => a.toLowerCase().split(/\s+/).some((w) => w.length >= 3 && !/^(road|from|outer|ring)$/.test(w) && t.toLowerCase().includes(w)));
    return arm || t.replace(/[.!?]+$/, '').trim().slice(0, 60) || null;
  }
  return null;
}

const PHRASE = {
  'en-IN': {
    flyover: { on: 'on the flyover', below: 'on the road below the flyover' },
    underpass: { inside: 'inside the underpass', above: 'on the road above the underpass' },
    toll: { before: 'before the toll booths', after: 'after crossing the toll booths' },
    junction: (v) => `vehicles coming from ${v}`,
    wrap: (list) => ` It is ${list.join(', ')}.`,
  },
  'te-IN': {
    flyover: { on: 'flyover meeda', below: 'flyover kindha road meeda' },
    underpass: { inside: 'underpass lopala', above: 'underpass paina road meeda' },
    toll: { before: 'toll booths ki mundu', after: 'toll daatina taruvata' },
    junction: (v) => `${v} nunchi vachche vaahanaalu`,
    wrap: (list) => ` Adi ${list.join(', ')}.`,
  },
  'hi-IN': {
    flyover: { on: 'flyover ke upar', below: 'flyover ke neeche wali sadak par' },
    underpass: { inside: 'underpass ke andar', above: 'underpass ke upar wali sadak par' },
    toll: { before: 'toll booth se pehle', after: 'toll paar karne ke baad' },
    junction: (v) => `${v} se aane wali gaadiyan`,
    wrap: (list) => ` Yeh ${list.join(', ')} hai.`,
  },
  'kn-IN': {
    flyover: { on: 'ಫ್ಲೈಓವರ್ ಮೇಲೆ', below: 'ಫ್ಲೈಓವರ್ ಕೆಳಗಿನ ರಸ್ತೆಯಲ್ಲಿ' },
    underpass: { inside: 'ಅಂಡರ್‌ಪಾಸ್ ಒಳಗೆ', above: 'ಅಂಡರ್‌ಪಾಸ್ ಮೇಲಿನ ರಸ್ತೆಯಲ್ಲಿ' },
    toll: { before: 'ಟೋಲ್ ಬೂತ್‌ಗಿಂತ ಮುಂಚೆ', after: 'ಟೋಲ್ ದಾಟಿದ ನಂತರ' },
    junction: (v) => `${v} ಕಡೆಯಿಂದ ಬರುವ ವಾಹನಗಳು`,
    wrap: (list) => ` ಅದು ${list.join(', ')}.`,
  },
  'ta-IN': {
    flyover: { on: 'மேம்பாலத்தின் மேல்', below: 'மேம்பாலத்தின் கீழே உள்ள சாலையில்' },
    underpass: { inside: 'சுரங்கப்பாதைக்குள்', above: 'சுரங்கப்பாதையின் மேலே உள்ள சாலையில்' },
    toll: { before: 'சுங்கச்சாவடிக்கு முன்', after: 'சுங்கச்சாவடியைக் கடந்த பிறகு' },
    junction: (v) => `${v} வழியாக வரும் வாகனங்கள்`,
    wrap: (list) => ` அது ${list.join(', ')}.`,
  },
};

/** answers: { flyover: 'below', toll: 'after', junction: 'Outer Ring Road from BTM Layout' } */
export function extrasPhrase(answers = {}, lang = 'en-IN') {
  const t = PHRASE[lang] || PHRASE['en-IN'];
  const list = [];
  for (const type of ['flyover', 'underpass', 'toll', 'junction']) {
    const v = answers[type];
    if (!v) continue;
    list.push(type === 'junction' ? t.junction(v) : t[type]?.[v]);
  }
  return list.filter(Boolean).length ? t.wrap(list.filter(Boolean)) : '';
}

/** English line for the dispatcher panel and the driver's directions. */
export function extrasForDispatch(answers = {}) {
  return extrasPhrase(answers, 'en-IN').trim().replace(/^It is /, '').replace(/\.$/, '');
}
