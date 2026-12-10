import { cityWordsForLabel } from './places.js';
const ORDINAL_HINDI = {
  1: 'pehla',
  2: 'doosra',
  3: 'teesra',
  4: 'chautha',
  5: 'panchva',
};

const LANDMARK_SPOKEN = {
  petrol_pump: 'petrol pump',
  school: 'school',
  temple: 'mandir',
  hospital: 'hospital',
  bus_stop: 'bus stop',
  junction: 'junction',
  landmark: 'landmark',
};

const RELATION_CONNECTOR = {
  after: 'uske baad',
  before: 'se pehle',
  near: 'ke paas',
  at: 'par',
  behind: 'ke peeche',
  opposite: 'ke saamne',
  between: 'ke beech',
};

/**
 * Formats a parsed transcript into a concise spoken read-back confirmation.
 * Example: "Samjha: doosra petrol pump, uske baad school. Sahi hai?"
 *
 * @param {{ landmarks?: Array<any>, direction?: string | null }} parsed
 * @returns {string}
 */
const CORRECT_Q = {
  'ta-IN': 'சரியா?', 'kn-IN': 'ಸರಿನಾ?', 'ml-IN': 'ശരിയാണോ?', 'mr-IN': 'बरोबर आहे का?',
  'bn-IN': 'ঠিক আছে?', 'gu-IN': 'બરાબર છે?', 'pa-IN': 'ਠੀਕ ਹੈ?', 'or-IN': 'ଠିକ୍ ଅଛି?', 'en-IN': 'Is that correct?',
};
const ORD_EN = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth' };
const REL_EN = {
  after: 'after',
  before: 'before',
  near: 'near',
  at: 'at',
  behind: 'behind',
  opposite: 'opposite',
  between: 'between',
};

export function formatReadback(parsed, lang = 'hi-IN') {
  if (CORRECT_Q[lang]) {
    const lms = Array.isArray(parsed?.landmarks) ? parsed.landmarks : [];
    // Landmark words like "petrol pump" / "school" are understood across Indian languages.
    const parts = lms.map((lm) =>
      [lm.ordinal ? ORD_EN[lm.ordinal] || `${lm.ordinal}th` : '', lm.type.replace('_', ' '), lm.relation ? REL_EN[lm.relation] : '']
        .filter(Boolean)
        .join(' ')
    );
    const dir = parsed?.direction && parsed.direction !== 'highway' ? `${parsed.direction}, ` : '';
    return `${dir}${parts.join(', ') || 'no landmark'}. ${CORRECT_Q[lang]}`;
  }
  return formatReadbackHi(parsed);
}

function formatReadbackHi(parsed) {
  const landmarks = Array.isArray(parsed?.landmarks) ? parsed.landmarks : [];
  if (landmarks.length === 0) {
    return 'Samjha: koi pakka landmark nahi mila. Sahi hai?';
  }

  const parts = [];
  for (let i = 0; i < landmarks.length; i += 1) {
    const lm = landmarks[i];
    const ord = lm.ordinal ? `${ORDINAL_HINDI[lm.ordinal] || `${lm.ordinal}th`} ` : '';
    const name = LANDMARK_SPOKEN[lm.type] || lm.type.replace('_', ' ');

    if (i === 0) {
      parts.push(`${ord}${name}`.trim());
    } else {
      const prevRel = landmarks[i - 1].relation;
      const connector = RELATION_CONNECTOR[prevRel] || 'aur';
      parts.push(`${connector} ${ord}${name}`.trim());
    }
  }

  const dirPrefix =
    parsed?.direction && parsed.direction !== 'highway'
      ? `${parsed.direction}, `
      : '';

  return `Samjha: ${dirPrefix}${parts.join(', ')}. Sahi hai?`;
}

/**
 * Classifies spoken Yes/No confirmation across Hindi, Telugu, and English.
 *
 * @param {string} text
 * @returns {'yes' | 'no' | null}
 */
export function classifyYesNo(text) {
  const normalized = (text || '').trim().toLowerCase();
  if (!normalized) return null;

  const yesWords = [
    'haan',
    'ha',
    'han',
    'ji',
    'avunu',
    'aunu',
    'yes',
    'yeah',
    'yep',
    'sahi',
    'correct',
    'ok',
    'okay',
    'theek',
    'हां',
    'हाँ',
    'అవును',
    'aama', 'aamaa', 'aam', 'ஆமா', 'ஆமாம்', 'ஆம்', 'houdu', 'haudu', 'ಹೌದು', 'athe', 'അതെ', 'ഉവ്വ്',
    'ho', 'हो', 'hyan', 'হ্যাঁ', 'હા', 'ਹਾਂ', 'ହଁ', 'sari', 'சரி', 'ಸರಿ', 'ಹೂಂ', 'ശരി', 'barobar', 'ঠিক', 'theek',
  ];
  const noWords = [
    'nahi',
    'nahin',
    'na',
    'kaadu',
    'kadu',
    'ledu',
    'no',
    'nope',
    'wrong',
    'galat',
    'नहीं',
    'నహి',
    'కాదు',
    'illa', 'illai', 'இல்லை', 'இல்ல', 'ಇಲ್ಲ', 'ഇല്ല', 'alla', 'അല്ല', 'नाही', 'না', 'ના', 'ਨਹੀਂ', 'ନା',
    'beda', 'ಬೇಡ', 'venda', 'வேண்டாம்', 'nako', 'नको',
  ];

  const tokens = normalized.split(/[\s,.;!?]+/).filter(Boolean);
  for (const tok of tokens) {
    if (noWords.includes(tok)) return 'no';
  }
  for (const tok of tokens) {
    if (yesWords.includes(tok)) return 'yes';
  }
  return null;
}

/**
 * Maps a spoken clarification answer onto the active clarification question's expected value.
 *
 * @param {string} text
 * @param {{ id?: string, options?: string[] }} clarification
 * @returns {string}
 */
export function matchClarificationSpeech(text, clarification) {
  const cleaned = (text || '').trim();
  const lower = cleaned.toLowerCase();

  // "I don't know" is a valid answer to every question: the gap is recorded, never guessed.
  if (/(i\s*)?(don'?t|do not|dont)\s+know|not\s+sure|no\s+idea|teliyadu|telidu|pata\s*nahi|maloom\s*nahi|malum\s*nahi|gottilla|theriyadhu|theriyathu|ariyilla|తెలియదు|पता नहीं|मालूम नहीं|ಗೊತ್ತಿಲ್ಲ|தெரியாது|അറിയില്ല|জানি না|ખબર નથી|ਪਤਾ ਨਹੀਂ/i.test(lower)) {
    return "I don't know";
  }

  if (clarification?.id === 'incident_relation') {
    if (/before|mundu|munde|mundhu|pehle|munche|munnadi|முன்|ಮುಂಚೆ|ముందు|पहले/i.test(lower)) return 'Just before it';
    if (/after|tarvata|taravata|taruvata|baad|nantara|pinnadi|piragu|பின்|ನಂತರ|తర్వాత|बाद/i.test(lower)) return 'Just after it';
    if (/right at|exact|there|akkade|akkada|wahin|wahi|alle|ange|அங்கே|ಅಲ್ಲೇ|అక్కడే|वहीं/i.test(lower)) return 'Right at it';
  }
  if (clarification?.id === 'caller_side') {
    if (/opposite|other side|across|avatali|saamne|doosri|aache|ethir|எதிர்|ಆಚೆ|అవతలి|सामने/i.test(lower)) return 'The opposite side';
    if (/my side|same|this side|ivatali|ee vaipu|isi taraf|meeda|ఇవతలి|इसी/i.test(lower)) return 'My side of the road';
  }
  if (clarification?.id === 'same_place') {
    if (/different|other|another|elsewhere|far|across|opposite|dusri|doosri|alag|vere|bere|veru|vera|వేరే|दूसरी|ಬೇರೆ|வேற/i.test(lower)) return 'A different place';
    if (/where i am|same|here|yahi|yahin|ikkade|ikkada|illi|inge|ide|ఇక్కడే|यहीं|ಇಲ್ಲೇ|இங்கே/i.test(lower)) return 'Where I am';
  }

  if (clarification?.id === 'direction' || clarification?.id === 'travel_direction') {
    // Options are the loaded road's end labels, e.g. ["Hyderabad side", "Bengaluru side"].
    for (const option of clarification.options || []) {
      if (cityWordsForLabel(option).some((w) => lower.includes(w.toLowerCase()))) {
        return option;
      }
    }
  }

  if (clarification?.id === 'nearby_landmark') {
    if (/temple|mandir|gudi|kovil|koil|devasthana|ambalam|mondir|గుడి|मंदिर|கோவில்|கோயில்|ದೇವಸ್ಥಾನ|ಗುಡಿ|അമ്പല|ക്ഷേത്ര|মন্দির|મંદિર|ਮੰਦਰ|ମନ୍ଦିର/i.test(lower)) {
      return 'temple';
    }
    if (/school|college|badi|pathshala|shaale|shala|పాఠశాల|బడి|स्कूल|शाळा|பள்ளி|ஸ்கூல்|ಶಾಲೆ|സ്കൂ|স্কুল|શાળા|ਸਕੂਲ|ବିଦ୍ୟାଳୟ/i.test(lower)) {
      return 'school';
    }
    if (/hospital|clinic|aspatal|dawakhana|asupatri|ఆసుపత్రి|अस्पताल/i.test(lower)) {
      return 'hospital';
    }
    if (/bus\s*stop|bus\s*stand|బస్/i.test(lower)) {
      return 'bus_stop';
    }
    if (/junction|chowk|chaurasta|circle|crossroad|జంక్షన్|చౌరస్తా|चौक/i.test(lower)) {
      return 'junction';
    }
    if (/neither|none|nahi|kaadu|ledu|illa|no|నహి|కాదు|नहीं|नाही|இல்லை|ಇಲ್ಲ|ഇല്ല|না|ના|ਨਹੀਂ/i.test(lower)) {
      return 'neither';
    }
  }

  if (clarification?.id === 'road_side') {
    if (/opposite|saamne|samne|eduruga|other side|across|सामने|ఎదురుగా/i.test(lower)) {
      return 'opposite side';
    }
    if (/my side|same side|mere taraf|maa vaipu|this side/i.test(lower)) {
      return 'my side';
    }
  }

  return cleaned;
}

/**
 * Checks whether an initial spoken landmark transcript has adequate confidence (>= 0.6),
 * at least 3 words, and is not merely repeated filler tokens.
 *
 * @param {string} text
 * @param {number} [confidence]
 * @returns {{ ok: boolean, reason?: 'short' | 'low_confidence' | 'repeated' }}
 */
export function evaluateSpeechQuality(text, confidence) {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 3) {
    return { ok: false, reason: 'short' };
  }
  const deduped = words.filter((w, i) => i === 0 || w.toLowerCase() !== words[i - 1].toLowerCase());
  if (deduped.length < 2 && words.length >= 3) {
    return { ok: false, reason: 'repeated' };
  }
  if (typeof confidence === 'number' && confidence > 0 && confidence < 0.6) {
    return { ok: false, reason: 'low_confidence' };
  }
  return { ok: true };
}
