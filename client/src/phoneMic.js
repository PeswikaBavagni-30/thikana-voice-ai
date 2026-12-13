/**
 * Phone mic.
 *
 *   renderPhoneMic(root)     the phone page (/mic?c=CODE): speak, and the words go to the console
 *   openPhoneMicPairing(cb)  the console's "Phone mic" button: QR to pair, then live text
 *
 * The phone only sends text. Locating, confirming and dispatching stay on the console.
 */
import QRCode from 'qrcode';
import { io } from 'socket.io-client';
import { createVoiceEngine, isSpeechRecognitionSupported } from './voice/voiceEngine.js';
import { LANGS } from './voice/callScript.js';
import { detectCallerLang } from './voice/detectLang.js';
import { buildReadback } from './voice/readback.js';
import { extraQuestion, alreadySaid, readExtraAnswer, extrasPhrase } from './voice/roadExtras.js';

/** Road situations near the place the caller named (flyover, toll, junction): at most 2. */
async function fetchExtras(notes, lang) {
  try {
    const post = (u, b) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((x) => (x.ok ? x.json() : null));
    const r = await post('/api/resolve', { text: notes.join('. '), lang, noLlm: true });
    const c = r?.candidates?.[0];
    if (!c || !Number.isFinite(c.lat)) return [];
    const e = await post('/api/road-extras', { lat: c.lat, lon: c.lon });
    return Array.isArray(e?.extras) ? e.extras : [];
  } catch (_e) { return []; }
}

/** A clean read-back from what the caller said: who is where, road, side, direction. */
async function cleanReadback(notes, lang) {
  const text = notes.join('. ');
  const opposite = /opposite|other side|across|avatali|edurugaa|saamne|doosri taraf|ಎದುರು|எதிர்/i.test(text);
  const towards = (text.match(/\btow[a-z]*\s+([\p{L}]+(?:\s+[\p{L}]+)?)/iu) || [])[1];
  let r = null;
  try {
    r = await fetch('/api/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang, noLlm: true }) }).then((x) => (x.ok ? x.json() : null));
  } catch (_e) { /* offline: words only */ }
  const top = r?.candidates?.[0];
  const roadName = top?.roadName || r?.route?.corridor?.road?.name || r?.route?.corridor?.name || '';
  let place = r?.route?.placeQuery || top?.name;
  // "Hosur Road ke paas, Hosur Road par": a road is not a landmark; use the pinned place instead.
  if (place && top?.name && roadName.toLowerCase().includes(place.toLowerCase())) place = top.name;
  if (!place) return null;
  const dir = towards || (r?.parsed?.direction && r.parsed.direction !== 'highway' ? r.parsed.direction.replace(/\s+side$/i, '') : null);
  const nice = (w) => (w ? w.replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : w);
  return buildReadback({
    you: r?.callerPlace?.name ? { kind: 'at', name: r.callerPlace.query || r.callerPlace.name } : null,
    place: lang !== 'en-IN' || /^(the|a)\s/i.test(place) ? place : `the ${place}`,
    road: top?.roadName || r?.route?.corridor?.road?.name || r?.route?.corridor?.name || null,
    opposite,
    towards: nice(dir),
  }, lang);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* ------------------------------ phone side ------------------------------ */

export function renderPhoneMic(root) {
  const fromUrl = (new URLSearchParams(location.search).get('c') || '').toUpperCase();
  const code = fromUrl || (localStorage.getItem('thikana-mic-code') || '').toUpperCase();
  if (fromUrl) localStorage.setItem('thikana-mic-code', fromUrl);
  const voice = createVoiceEngine();
  const canSpeak = isSpeechRecognitionSupported();
  let lang = localStorage.getItem('thikana-mic-lang') || 'en-IN';
  let listening = false;
  let awaiting = null; // the prompt the caller is answering

  root.innerHTML = `
    <div class="pm">
      <p class="pm-brand">THIKANA · Emergency line</p>
      <p id="pm-state" class="pm-state">Connecting…</p>
      <div id="pm-steps" class="pm-steps" aria-label="Call progress" hidden>${'<i></i>'.repeat(8)}<span id="pm-step-text"></span></div>
      <div id="pm-prompt" class="pm-prompt" hidden></div>
      <div id="pm-quick" class="pm-quick" hidden><button type="button">Yes</button><button type="button">No</button><button type="button">I don't know</button></div>
      <div id="pm-opts" class="pm-opts"></div>
      <button id="pm-btn" class="pm-btn" type="button" ${canSpeak ? '' : 'disabled'}>
        <span class="pm-ring r1"></span><span class="pm-ring r2"></span>
        <span class="pm-dot"></span><span id="pm-label">Tap and speak</span>
      </button>
      <p id="pm-heard" class="pm-heard"></p>
      <label class="pm-lang">Language
        <select id="pm-langsel">${LANGS.map((l) => `<option value="${l.code}">${esc(l.label)}</option>`).join('')}<option value="en-IN">English</option></select>
      </label>
      <form id="pm-type" class="pm-type"><input id="pm-text" placeholder="Or type and send" autocomplete="off"><button>Send</button></form>
      ${canSpeak ? '' : '<p class="pm-warn">This browser has no speech recognition. Use Chrome, or type below.</p>'}
      <p class="pm-note">Prototype; not connected to 112. A dispatcher sees everything you say.</p>
    </div>`;
  const $ = (s) => root.querySelector(s);
  $('#pm-langsel').value = lang;
  $('#pm-langsel').addEventListener('change', (e) => { lang = e.target.value; localStorage.setItem('thikana-mic-lang', lang); });

  const setState = (t, cls = '') => { $('#pm-state').textContent = t; $('#pm-state').className = `pm-state ${cls}`; };
  const send = (text, final) =>
    fetch('/api/mic/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, text, final, lang }) })
      .then((r) => {
        if (r.status === 404) setState('This phone is not paired. Scan the QR on the dispatcher screen.', 'bad');
        else if (final) setState(awaiting ? 'Answer sent ✓' : 'Sent to the dispatcher ✓', 'ok');
      })
      .catch(() => setState('No connection. Check the internet and try again.', 'bad'));

  let greeted = false;
  let assessed = false;
  let askedLocation = false;
  let askedSide = false;
  let askedDirection = false;
  let askedLandmark = false;
  let askedConfirm = false;
  let confirmedDone = false;
  const callerNotes = [];
  let extrasPromise = null;
  let extrasQueue = null;
  let currentExtra = null;
  const extraAnswers = {};

  const CALM_LINE = {
    'te-IN': 'సరే, దయచేసి ప్రశాంతంగా ఉండండి. మేము మీకు సహాయం చేస్తాము. ఎవరికైనా తీవ్రమైన గాయాలయ్యాయా లేదా తక్షణ ప్రమాదం ఉందా?',
    'hi-IN': 'ठीक है, कृपया शांत रहें। हम आपकी मदद करेंगे। क्या कोई गंभीर रूप से घायल है या किसी को तुरंत खतरा है?',
    'kn-IN': 'ಸರಿ, ದಯವಿಟ್ಟು ಶಾಂತವಾಗಿರಿ. ನಾವು ನಿಮಗೆ ಸಹಾಯ ಮಾಡುತ್ತೇವೆ. ಯಾರಿಗಾದರೂ ಗಂಭೀರ ಗಾಯವಾಗಿದೆಯೇ ಅಥವಾ ತಕ್ಷಣದ ಅಪಾಯವಿದೆಯೇ?',
    'ta-IN': 'சரி, தயவுசெய்து அமைதியாக இருங்கள். நாங்கள் உங்களுக்கு உதவுவோம். யாருக்காவது பலத்த காயம் ஏற்பட்டதா அல்லது உடனடி ஆபத்து உள்ளதா?',
    'en-IN': 'Okay, please stay calm. We will help you. Is anyone seriously injured or in immediate danger?',
  };

  const UNDERSTOOD_LOC_LINE = {
    'te-IN': 'అర్థమైంది. మీరు ప్రస్తుతం ప్రమాదం జరిగిన చోట ఉన్నారా, లేక దగ్గరలో ఎక్కడ నుండైనా కాల్ చేస్తున్నారా?',
    'hi-IN': 'समझ गया। क्या आप अभी दुर्घटना वाली जगह पर हैं, या पास में कहीं से कॉल कर रहे हैं?',
    'kn-IN': 'ಅರ್ಥವಾಯಿತು. ನೀವು ಈಗ ಅಪಘಾತ ನಡೆದ ಸ್ಥಳದಲ್ಲಿ ಇದ್ದೀರಾ, ಅಥವಾ ಹತ್ತಿರದ ಬೇರೆ ಸ್ಥಳದಿಂದ ಕರೆ ಮಾಡುತ್ತಿದ್ದೀರಾ?',
    'ta-IN': 'புரிந்தது. நீங்கள் தற்போது விபத்து நடந்த இடத்தில் இருக்கிறீர்களா, அல்லது அருகில் வேறு இடத்திலிருந்து அழைக்கிறீர்களா?',
    'en-IN': 'Understood. Are you currently at the accident location, or are you calling from somewhere nearby?',
  };

  // {place} = where the caller said they are; without it, "where you are".
  const SIDE_LINE = {
    'te-IN': 'ధన్యవాదాలు. నిర్ధారించుకోవడానికి, ప్రమాదం {place}కి ఎదురుగా ఉన్న రోడ్డు వైపు జరిగిందా, లేక అదే వైపున జరిగిందా?',
    'hi-IN': 'धन्यवाद। बस पुष्टि करने के लिए, क्या दुर्घटना {place} के सामने वाली सड़क की तरफ हुई है, या उसी तरफ?',
    'kn-IN': 'ಧನ್ಯವಾದಗಳು. ಖಚಿತಪಡಿಸಿಕೊಳ್ಳಲು, ಅಪಘಾತವು {place} ಎದುರಿನ ರಸ್ತೆ ಬದಿಯಲ್ಲಿ ನಡೆದಿದೆಯೇ, ಅಥವಾ ಅದೇ ಬದಿಯಲ್ಲೇ?',
    'ta-IN': 'நன்றி. உறுதிப்படுத்த, விபத்து {place} எதிர்ப்புற சாலைப் பக்கத்தில் நடந்ததா, அல்லது அதே பக்கத்திலா?',
    'en-IN': 'Thank you. Just to confirm, is the accident on the opposite side of the road from {place}, or on the same side?',
  };
  const HERE = { 'te-IN': 'మీరు ఉన్న చోటు', 'hi-IN': 'आप जहाँ हैं', 'kn-IN': 'ನೀವು ಇರುವ ಸ್ಥಳ', 'ta-IN': 'நீங்கள் இருக்கும் இடம்', 'en-IN': 'where you are' };
  const sideLine = async () => {
    let place = null;
    try {
      const r = await fetch('/api/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: callerNotes.join('. '), lang, noLlm: true }) }).then((x) => (x.ok ? x.json() : null));
      place = r?.callerPlace?.query || r?.callerPlace?.name || null;
    } catch (_e) { /* generic line */ }
    if (place) place = place.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    return (SIDE_LINE[lang] || SIDE_LINE['en-IN']).replace('{place}', place || HERE[lang] || HERE['en-IN']);
  };

  // Read-back answered "no": ask for the right location, then read back again (at most twice).
  const NO_RE = /^\s*(no|nope|wrong|not correct|incorrect|kaadu|kadu|ledu|ledhu|thappu|nahi|nahin|galat|illa|illai|alla|తప్పు|కాదు|లేదు|नहीं|गलत|ಇಲ್ಲ|ತಪ್ಪು|இல்லை|தவறு)\b/i;
  const FIX_LINE = {
    'te-IN': 'క్షమించండి. సరైన లొకేషన్ మళ్ళీ చెప్పండి: ప్రమాదం ఎక్కడ, దగ్గరలో ఏ ల్యాండ్‌మార్క్ ఉంది?',
    'hi-IN': 'माफ़ कीजिए। सही लोकेशन फिर से बताइए: दुर्घटना कहाँ हुई है, पास में कौन सा लैंडमार्क है?',
    'kn-IN': 'ಕ್ಷಮಿಸಿ. ಸರಿಯಾದ ಸ್ಥಳವನ್ನು ಮತ್ತೆ ಹೇಳಿ: ಅಪಘಾತ ಎಲ್ಲಿ, ಹತ್ತಿರ ಯಾವ ಲ್ಯಾಂಡ್‌ಮಾರ್ಕ್ ಇದೆ?',
    'ta-IN': 'மன்னிக்கவும். சரியான இடத்தை மீண்டும் சொல்லுங்கள்: விபத்து எங்கே, அருகில் என்ன அடையாளம் உள்ளது?',
    'en-IN': 'Sorry. Please tell me the correct location again: where is the accident, and what landmark is near it?',
  };
  let fixing = false;
  let fixes = 0;

  const DIRECTION_LINE = {
    'te-IN': 'అర్థమైంది. ప్రమాదం జరిగిన చోట వాహనాలు ఏ దిశలో వెళ్తున్నాయో చెప్పగలరా?',
    'hi-IN': 'समझ गया। क्या आप बता सकते हैं कि दुर्घटना वाली जगह पर वाहन किस दिशा में जा रहे हैं?',
    'kn-IN': 'ಅರ್ಥವಾಯಿತು. ಅಪಘಾತ ನಡೆದ ಸ್ಥಳದಲ್ಲಿ ವಾಹನಗಳು ಯಾವ ದಿಕ್ಕಿನಲ್ಲಿ ಚಲಿಸುತ್ತಿವೆ ಎಂದು ಹೇಳಬಲ್ಲಿರಾ?',
    'ta-IN': 'புரிந்தது. விபத்து நடந்த இடத்தில் வாகனங்கள் எந்த திசையில் செல்கின்றன என்று சொல்ல முடியுமா?',
    'en-IN': 'Understood. Can you tell me which direction the vehicles are travelling at the accident spot?',
  };

  const LANDMARK_LINE = {
    'te-IN': 'దగ్గరలో ఏదైనా ఇతర ల్యాండ్‌మార్క్ కనిపిస్తోందా? అంటే షాప్, సిగ్నల్, లేదా బస్ స్టాప్ లాంటిది?',
    'hi-IN': 'क्या आपको पास में कोई और लैंडमार्क दिख रहा है, जैसे कोई दुकान, सिग्नल या बस स्टॉप?',
    'kn-IN': 'ಹತ್ತಿರದಲ್ಲಿ ಬೇರೆ ಯಾವುದಾದರೂ ಲ್ಯಾಂಡ್‌ಮಾರ್ಕ್ ಕಾಣಿಸುತ್ತಿದೆಯೇ, ಉದಾಹರಣೆಗೆ ಅಂಗಡಿ, ಸಿಗ್ನಲ್ ಅಥವಾ ಬಸ್ ನಿಲ್ದಾಣ?',
    'ta-IN': 'அருகில் வேறு ஏதேனும் அடையாளம் தெரிகிறதா, உதாரணமாக கடை, சிக்னல் அல்லது பஸ் நிறுத்தம்?',
    'en-IN': 'Can you still see any nearby landmarks, like a shop, signal, or bus stop?',
  };

  const CONFIRM_PREFIX = {
    'te-IN': 'ధన్యవాదాలు. లొకేషన్‌ను నిర్ధారిస్తాను: ',
    'hi-IN': 'धन्यवाद। मैं लोकेशन की पुष्टि करता हूँ: ',
    'kn-IN': 'ಧನ್ಯವಾದಗಳು. ಸ್ಥಳವನ್ನು ಖಚಿತಪಡಿಸುತ್ತೇನೆ: ',
    'ta-IN': 'நன்றி. இடத்தை உறுதிப்படுத்துகிறேன்: ',
    'en-IN': 'Thank you. Let me confirm the location: ',
  };

  const CONFIRM_SUFFIX = {
    'te-IN': '. ఇది సరైనదేనా?',
    'hi-IN': '. क्या यह सही है?',
    'kn-IN': '. ಇದು ಸರಿಯಾಗಿದೆಯೇ?',
    'ta-IN': '. இது சரியானதா?',
    'en-IN': '. Is this correct?',
  };

  const HELP_LINE = {
    'te-IN': 'ధన్యవాదాలు, మేము వెంటనే సహాయం ఏర్పాటు చేస్తాము. దయచేసి లైన్‌లో ఉండండి.',
    'hi-IN': 'धन्यवाद, हम तुरंत मदद भेज रहे हैं। कृपया लाइन पर बने रहें।',
    'kn-IN': 'ಧನ್ಯವಾದಗಳು, ನಾವು ತಕ್ಷಣ ಸಹಾಯವನ್ನು ವ್ಯವಸ್ಥೆ ಮಾಡುತ್ತೇವೆ. ದಯವಿಟ್ಟು ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.',
    'ta-IN': 'நன்றி, நாங்கள் உடனடியாக உதவியை ஏற்பாடு செய்கிறோம். தயவுசெய்து லைனில் இருங்கள்.',
    'en-IN': 'Thank you, we will arrange help immediately. Please stay on the line.',
  };

  const GREET_LINE = {
    'te-IN': 'నమస్తే, ఇది ఎమర్జెన్సీ లైన్.',
    'hi-IN': 'नमस्ते, यह इमरजेंसी लाइन है।',
    'kn-IN': 'ನಮಸ್ಕಾರ, ಇದು ತುರ್ತು ಲೈನ್.',
    'ta-IN': 'வணக்கம், இது அவசர உதவி லைன்.',
    'en-IN': 'Namaste, this is the emergency line.',
  };

  // ---- Thikana speaks. The mic opens while it speaks, so the caller can cut in (barge-in). ----
  let lastQ = null; // the question the caller is answering
  let speaking = false;
  const reasked = new Set();
  let askPending = false; // the dispatcher asked something outside the script
  let resumeQ = null;
  const tokens = (t) => String(t || '').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const words = (t) => tokens(t).filter((w) => w.length > 2);
  /** Longest run of words in `w` that appears, in order, inside the question. */
  const longestRun = (w, q) => {
    let best = 0;
    for (let i = 0; i < w.length; i += 1) {
      for (let j = 0; j < q.length; j += 1) {
        let n = 0;
        while (i + n < w.length && j + n < q.length && w[i + n] === q[j + n]) n += 1;
        best = Math.max(best, n);
      }
    }
    return best;
  };
  /**
   * Recognition picked up Thikana's own voice from the speaker. Only used WHILE Thikana speaks: afterwards
   * a real answer often repeats the question ("calling from somewhere nearby") and must be kept.
   */
  const isEcho = (t) => {
    const w = tokens(t);
    if (!w.length || !lastQ) return false;
    return longestRun(w, tokens(lastQ)) / w.length >= 0.5;
  };
  /** The caller cut in: drop the piece of Thikana's question heard before their words. */
  const stripEcho = (t) => {
    const raw = String(t).trim().split(/\s+/);
    const q = tokens(lastQ);
    for (let n = raw.length - 1; n >= 3; n -= 1) {
      const head = tokens(raw.slice(0, n).join(' '));
      if (head.length >= 3 && longestRun(head, q) === head.length) return raw.slice(n).join(' ');
    }
    return String(t).trim();
  };
  // One mic session and one spoken line at a time. Late events from an older one are ignored.
  let micId = 0;
  let sayId = 0;
  let quietTries = 0;
  let relistenTimer = null;
  const MAX_QUIET_TRIES = 6;
  function stopMic() {
    micId += 1;
    clearTimeout(relistenTimer);
    voice.stopListening();
    setListening(false);
  }
  /** Opens a fresh mic shortly after the old one closed (phones refuse two at once). */
  function relisten(ms = 250) {
    clearTimeout(relistenTimer);
    relistenTimer = setTimeout(() => { if (!listening) listen(); }, ms);
  }
  function hush() {
    sayId += 1;
    speaking = false;
    voice.stopSpeaking();
    root.querySelector('.pm').classList.remove('is-speaking');
  }
  // Progress dots: how far the 8 steps have got.
  const showSteps = () => {
    const done = [greeted, assessed, askedLocation, askedSide, askedDirection, askedLandmark, askedConfirm, confirmedDone].filter(Boolean).length;
    $('#pm-steps').hidden = false;
    $('#pm-steps').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < done));
    $('#pm-step-text').textContent = confirmedDone ? 'Help is on the way' : `Step ${Math.max(1, done)} of 8`;
  };
  function say(q, { listenAfter = true } = {}) {
    stopMic();
    hush();
    const id = sayId;
    quietTries = 0;
    lastQ = listenAfter ? q : null;
    showSteps();
    $('#pm-quick').hidden = !listenAfter || !greeted || !assessed;
    root.querySelector('.pm').classList.add('is-speaking');
    $('#pm-prompt').hidden = false;
    $('#pm-prompt').textContent = q;
    send(`__AI__:${q}`, true);
    speaking = true;
    let watchdog = null;
    const done = () => {
      clearTimeout(watchdog);
      if (id !== sayId) return; // cut in, or a newer line is playing
      hush();
      stopMic(); // the mic open during speech holds Thikana's own words: start a clean one
      if (listenAfter && canSpeak) relisten();
    };
    // Some phones never report the end of speech: do not wait for ever.
    watchdog = setTimeout(done, 4000 + q.length * 110);
    voice.speak(q, { lang, onEnd: done });
    // Barge-in: listen while speaking, after a short gap so the first words are not taken as echo.
    if (listenAfter && canSpeak) setTimeout(() => { if (id === sayId && speaking && !listening) listen(); }, 700);
  }

  const readBack = async () => {
    askedConfirm = true;
      const notes = callerNotes.filter((n) => !/^\s*(no|nope|nothing|none|ledu|ledhu|nahi|nahin|illa|illai)\s*[.!]*\s*$/i.test(n));
      let clean = await cleanReadback(notes, lang);
      const extra = extrasPhrase(extraAnswers, lang);
      if (clean && extra) {
        const m = clean.match(/\s*[^.?!।]*[?？]\s*$/);
        clean = m ? `${clean.slice(0, m.index)}${extra}${clean.slice(m.index)}` : `${clean}${extra}`;
      }
      const confirmQ = clean || `${CONFIRM_PREFIX[lang] || CONFIRM_PREFIX['en-IN']}${notes.slice(0, 2).join(' ')}${CONFIRM_SUFFIX[lang] || CONFIRM_SUFFIX['en-IN']}`;
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = confirmQ;
      say(confirmQ);
  };

  // What the caller has already told us, so that step is not asked again. The read-back at the end
  // confirms everything, and a "no" there corrects it, so skipping is safe.
  const knownFacts = async () => {
    const text = callerNotes.join('. ');
    let r = null;
    try {
      r = await fetch('/api/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang, noLlm: true }) }).then((x) => (x.ok ? x.json() : null));
    } catch (_e) { /* ask everything */ }
    const sameSpot = /\b(i am|i'm|we are|we're) (at|on) the (accident|spot)|\b(accident spot|right here)\b|\b(ikkade|ikkada ne|yahin|yahi|illiye|inge)\b/i.test(text);
    const side = /\b(opposite|other side|same side|this side|across the road|avatali|edurugaa|eduruga|ade vaipu|ee vaipu|saamne|samne|doosri taraf|dusri taraf|isi taraf|usi taraf|ide kade|ade kade)\b|ఎదురు|అదే వైపు|సామ్నే|सामने|दूसरी तरफ|उसी तरफ|ಎದುರು|ಅದೇ ಬದಿ|எதிர்|அதே பக்கம்/i.test(text);
    const notSide = text.replace(/\b(ade|ee|aa|avatali|same|other|this|opposite) (vaipu|side|taraf|kade)\b/gi, ' ');
    const direction = /\b(towards?|heading (to|for)|going (to|towards)|bound for)\s+\p{L}/iu.test(notSide)
      || /\p{L}{3,}\s+(vaipu|vaipuga|ki taraf|ke taraf|ki or|kade|pakkam|pakkama)\b/iu.test(notSide)
      || /వైపు|की तरफ|की ओर|ಕಡೆ|பக்கம்/u.test(notSide)
      || Boolean(r?.parsed?.direction && r.parsed.direction !== 'highway' && !/side$/i.test(r.parsed.direction));
    return {
      caller: Boolean(r?.callerPlace) || sameSpot,
      side,
      direction,
      landmark: Boolean(r?.route?.placeQuery && r?.candidates?.length),
    };
  };

  const ask = (q) => { $('#pm-prompt').hidden = false; $('#pm-prompt').textContent = q; say(q); };
  async function askNext() {
    const known = await knownFacts();
    if (!askedLocation) {
      askedLocation = true;
      if (!known.caller) return ask(UNDERSTOOD_LOC_LINE[lang] || UNDERSTOOD_LOC_LINE['en-IN']);
    }
    if (!askedSide) {
      askedSide = true;
      if (!known.side) return ask(await sideLine());
    }
    if (!askedDirection) {
      askedDirection = true;
      if (!known.direction) return ask(DIRECTION_LINE[lang] || DIRECTION_LINE['en-IN']);
    }
    // Road extras (flyover / toll / junction), at most 2, only those not already said.
    if (extrasQueue === null) {
      const all = await (extrasPromise || fetchExtras(callerNotes, lang));
      const said = callerNotes.join(' ');
      extrasQueue = all.filter((e) => !alreadySaid(e, said)).slice(0, 2);
    }
    currentExtra = extrasQueue.shift() || null;
    const exQ = currentExtra && extraQuestion(currentExtra, lang);
    if (exQ) {
      $('#pm-opts').innerHTML = `<button type="button" class="pm-opt">I don't know</button>`;
      $('#pm-opts').querySelector('button').addEventListener('click', () => { hush(); stopMic(); sendFinal("I don't know"); });
      return ask(exQ);
    }
    if (!askedLandmark) {
      askedLandmark = true;
      if (Object.values(extraAnswers).some(Boolean)) send(`__EXTRAS__:${JSON.stringify(extraAnswers)}`, true);
      if (!known.landmark) return ask(LANDMARK_LINE[lang] || LANDMARK_LINE['en-IN']);
    }
    return readBack();
  }

  const sendFinal = async (text) => {
    const detected = detectCallerLang(text);
    // Romanized Telugu/Hindi ("Avunu, okaru gayapaddaru") looks like English letters: once the call is in
    // an Indian language, only another Indian language switches it, never a guess of English.
    if (detected && detected !== lang && !(detected === 'en-IN' && lang !== 'en-IN')) {
      lang = detected;
      $('#pm-langsel').value = lang;
      localStorage.setItem('thikana-mic-lang', lang);
    }
    $('#pm-heard').textContent = text;
    $('#pm-opts').innerHTML = '';
    const wasAwaiting = awaiting;
    awaiting = null;
    // The caller's words must reach the dispatcher BEFORE Thikana's reply, or the log runs a step ahead.
    await send(text, true);
    if (askPending) {
      // Answer to the dispatcher's own question: goes back translated, then the script carries on.
      askPending = false;
      send(`__ASKANS__:${text}`, true);
      const back = resumeQ;
      resumeQ = null;
      if (back) say(back); else lastQ = null;
      return;
    }
    // Did they answer the question? If not (didn't hear / off-topic), ask it once more, simpler.
    if (lastQ && !confirmedDone && !reasked.has(lastQ) && text !== "I don't know" && !Object.values(GREET_LINE).includes(lastQ)) {
      const q = lastQ;
      const c = await fetch('/api/answer-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: q, answer: text, lang }) })
        .then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (c && c.ok === false) {
        const again = c.reask || q;
        reasked.add(q);
        reasked.add(again);
        say(again);
        return;
      }
    }
    const isGreeting = /^\s*(hello|hi|hey|namaste|namaskaram|vanakkam|namaskara|హలో|హాయ్|నమస్కారం|నమస్తే|हेलो|हाय|नमस्ते)\s*[.!?]*\s*$/i.test(text);
    // A panicking caller may skip "hello" and go straight to the accident: start the script there.
    if (!wasAwaiting && !greeted && !isGreeting) greeted = true;
    // Thikana already greeted when the call opened: a "hello" back is not the emergency, keep listening.
    if (!wasAwaiting && isGreeting && greeted && !assessed) { listen(); return; }
    if (!wasAwaiting && isGreeting) {
      greeted = true;
      const greetLang = detectCallerLang(text) || lang;
      if (greetLang !== lang) { lang = greetLang; $('#pm-langsel').value = lang; localStorage.setItem('thikana-mic-lang', lang); }
      const greet = GREET_LINE[lang] || GREET_LINE['en-IN'];
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = greet;
      say(greet);
    } else if (!wasAwaiting && greeted && !assessed) {
      assessed = true;
      callerNotes.push(text);
      extrasPromise = fetchExtras(callerNotes.slice(), lang);
      const calm = CALM_LINE[lang] || CALM_LINE['en-IN'];
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = calm;
      say(calm);
    } else if (!wasAwaiting && greeted && assessed && !askedConfirm) {
      // Injury answered, or any later answer: ask only what the caller has not said yet.
      callerNotes.push(text);
      if (currentExtra) extraAnswers[currentExtra.type] = readExtraAnswer(currentExtra, text);
      await askNext();
    } else if (!wasAwaiting && askedConfirm && !confirmedDone && !fixing && fixes < 2 && NO_RE.test(text)) {
      fixing = true;
      fixes += 1;
      send('__FIX__', true);
      const fixQ = FIX_LINE[lang] || FIX_LINE['en-IN'];
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = fixQ;
      say(fixQ);
    } else if (!wasAwaiting && fixing) {
      fixing = false;
      // The correction replaces every place detail; the first line named the old place too, so keep only the injury line.
      const injury = callerNotes[1];
      callerNotes.length = 0;
      callerNotes.push(text);
      if (injury) callerNotes.push(injury);
      for (const k of Object.keys(extraAnswers)) delete extraAnswers[k];
      send('__EXTRAS__:{}', true);
      await readBack();
    } else if (!wasAwaiting && askedConfirm && !confirmedDone) {
      confirmedDone = true;
      const helpMsg = HELP_LINE[lang] || HELP_LINE['en-IN'];
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = helpMsg;
      say(helpMsg, { listenAfter: false });
    }
  };

  const setListening = (on) => {
    listening = on;
    $('#pm-btn').classList.toggle('is-on', on);
    $('#pm-label').textContent = on ? 'Listening… tap when done' : awaiting ? 'Tap to answer' : 'Tap and speak';
  };

  function listen() {
    if (!canSpeak || listening) return;
    clearTimeout(relistenTimer);
    micId += 1;
    const id = micId;
    const stale = () => id !== micId;
    let cutIn = false;
    // Nothing usable was heard: keep the mic open while a question waits, then ask for a tap.
    const tryAgain = (message) => {
      stopMic();
      if (speaking) { relisten(); return; }
      quietTries += 1;
      if (lastQ && quietTries < MAX_QUIET_TRIES) { relisten(400); return; }
      setState(message, 'warn');
    };
    $('#pm-heard').textContent = '';
    setListening(true);
    voice.startListening({
      lang,
      // Describing the place takes longer, with pauses: wait 2.5s of quiet. Short answers: 1.5s.
      pauseMs: !assessed || fixing ? 2500 : 1500,
      onInterim: (t) => {
        if (stale()) return;
        if (speaking) {
          if (isEcho(t) || words(t).length < 2) return; // our own voice, or a short noise
          hush(); // caller cut in
          cutIn = true;
        }
        const shown = cutIn ? stripEcho(t) : t;
        $('#pm-heard').textContent = shown;
        send(shown, false);
      },
      onFinal: ({ transcript }) => {
        if (stale()) return;
        stopMic();
        if (speaking) {
          if (isEcho(transcript)) { relisten(); return; }
          hush();
          cutIn = true;
        }
        quietTries = 0;
        sendFinal(cutIn ? stripEcho(transcript) : transcript);
      },
      onSilence: () => { if (!stale()) tryAgain('Didn’t hear anything. Tap and speak again.'); },
      onError: (e) => {
        if (stale()) return;
        if (e === 'not-allowed' || e === 'service-not-allowed' || e === 'audio-capture') {
          stopMic();
          setState('Microphone blocked. Allow it in the browser settings, or type below.', 'bad');
          return;
        }
        tryAgain('Voice stopped. Tap to try again.');
      },
      // The browser closed the mic by itself, with nothing heard.
      onEnd: () => { if (!stale()) tryAgain('Voice stopped. Tap to try again.'); },
    });
  }

  if (!code) setState('No pairing code. Scan the QR on the dispatcher screen.', 'bad');
  else {
    // Thikana's questions and read-back arrive here: shown, spoken, then the mic opens.
    const socket = io({ path: '/socket.io', transports: ['websocket', 'polling'], auth: { role: 'mic', code } });
    socket.on('connect', () => setState(`Connected · code ${code}`, 'ok'));
    socket.on('connect_error', () => setState('Not paired or no connection. Scan the QR on the dispatcher screen.', 'bad'));
    socket.on('disconnect', () => setState('Connection lost… reconnecting', 'warn'));
    socket.on('mic:say', (m) => {
      // The phone runs its own 8-step script; only the dispatcher's "Ask the caller" questions cut in.
      if (m?.kind !== 'ask' || !m.text) return;
      if (!askPending) resumeQ = lastQ; // the script question to come back to
      askPending = true;
      say(m.text);
    });
      setState(awaiting ? 'Thikana is asking you…' : 'Thikana', 'ok');

  }

  $('#pm-btn').addEventListener('click', () => {
    // Tapping while Thikana talks = "let me speak": stop it, keep the mic.
    quietTries = 0;
    if (speaking) { hush(); stopMic(); relisten(150); return; }
    if (listening) { voice.finishListening(); return; }
    voice.stopSpeaking();
    // First tap opens the call: Thikana greets first, like a real call-taker, then listens.
    if (!greeted && !lastQ) {
      greeted = true;
      const greet = GREET_LINE[lang] || GREET_LINE['en-IN'];
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = greet;
      say(greet);
      return;
    }
    listen();
  });

  $('#pm-quick').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hush();
    stopMic();
    sendFinal(b.textContent);
  });

  $('#pm-type').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('#pm-text').value.trim();
    if (!t) return;
    $('#pm-text').value = '';
    hush();
    stopMic();
    sendFinal(t);
  });
}

/* ----------------------------- console side ----------------------------- */

/**
 * Pairs a phone and feeds its text to the console.
 * @param {{ realtime: { on: Function, off?: Function }, onInterim: (t:string)=>void, onFinal: (t:string, lang:string|null)=>void }} opts
 */
export async function openPhoneMicPairing({ realtime, onInterim, onFinal }) {
  const pair = await fetch('/api/mic/pair', { method: 'POST', headers: authHeaders() }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!pair?.code) {
    alert('Could not start Phone mic. Is the server running?');
    return;
  }
  const sys = await fetch('/api/system').then((r) => r.json()).catch(() => ({}));
  const pub = sys.callerUrl?.public ? sys.callerUrl.public.replace(/\/call$/, '') : null;
  const httpsHere = location.protocol === 'https:' && !/^(localhost|127\.)/.test(location.hostname);
  const base = pub || (httpsHere ? location.origin : (sys.callerUrl?.lan?.[0] || location.origin).replace(/\/call$/, ''));
  const url = `${base}/mic?c=${pair.code}`;
  const secure = url.startsWith('https://');

  activeCode = pair.code;
  if (!listenerAttached) {
    listenerAttached = true;
    realtime.on('mic:phone', (m) => {
      if (m.code !== activeCode) return;
      phoneConnected = m.connected;
      setBadge(m.connected ? `Phone mic · connected (${m.code})` : 'Phone mic · phone offline');
    });
    realtime.on('mic:text', (m) => {
      if (m.code !== activeCode) return;
      setBadge(m.final ? 'Phone mic · received' : 'Phone mic · hearing…');
      if (m.final) handlers.onFinal?.(m.text, m.lang);
      else handlers.onInterim?.(m.text);
    });
  }
  handlers = { onInterim, onFinal };

  const overlay = document.createElement('div');
  overlay.className = 'qr-overlay';
  overlay.innerHTML = `
    <div class="qr-card" role="dialog" aria-label="Pair a phone as microphone">
      <button type="button" class="qr-close" aria-label="Close">✕</button>
      <h2>Use your phone as the microphone</h2>
      <canvas id="pm-qr"></canvas>
      <a class="qr-url" href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>
      <p>Code <b>${esc(pair.code)}</b>. Speak on the phone: the words appear in the transcript box here and the location is found automatically.</p>
      ${secure ? '' : '<p class="qr-warn">Not HTTPS: phones block the microphone. Start the tunnel and set PUBLIC_URL.</p>'}
      <p class="qr-note">This link stays the same every time (same code). Bookmark it on the phone. You can close this window; the phone stays paired.</p>
    </div>`;
  document.body.appendChild(overlay);
  QRCode.toCanvas(overlay.querySelector('#pm-qr'), url, { width: 240, margin: 1 }).catch(() => {});
  const close = () => overlay.remove();
  overlay.querySelector('.qr-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  setBadge(`Phone mic · paired (${pair.code})`);
}

let activeCode = null;
let listenerAttached = false;
let handlers = {};
let phoneConnected = false;

/** The paired phone's code, or null when no phone is paired on this console. */
export function phoneMicCode() {
  return activeCode;
}

/**
 * Sends Thikana's question or read-back to the paired phone: shown and spoken there.
 * kind: 'question' (free answer, optional options), 'yesno', 'info', 'done'.
 */
export function sayOnPhone(text, { kind = 'info', options = [], lang = 'en-IN' } = {}) {
  if (!activeCode || !text) return Promise.resolve(false);
  return fetch('/api/mic/say', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ code: activeCode, text, kind, options, lang }),
  }).then((r) => r.ok).catch(() => false);
}

/**
 * Pairs silently on load when this console already has a phone code, so a bookmarked phone
 * link works without opening the QR again.
 */
export async function autoPairPhoneMic({ realtime, onInterim, onFinal }) {
  const pair = await fetch('/api/mic/pair', { method: 'POST', headers: authHeaders() }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!pair?.code) return;
  activeCode = pair.code;
  handlers = { onInterim, onFinal };
  if (!listenerAttached) {
    listenerAttached = true;
    realtime.on('mic:phone', (m) => {
      if (m.code !== activeCode) return;
      phoneConnected = m.connected;
      setBadge(m.connected ? `Phone mic · connected (${m.code})` : 'Phone mic · phone offline');
    });
    realtime.on('mic:text', (m) => {
      if (m.code !== activeCode) return;
      setBadge(m.final ? 'Phone mic · received' : 'Phone mic · hearing…');
      if (m.final) handlers.onFinal?.(m.text, m.lang);
      else handlers.onInterim?.(m.text);
    });
  }
}

function setBadge(text) {
  const b = document.querySelector('#phone-mic-btn');
  if (b) b.textContent = `📱 ${text}`;
}

function authHeaders() {
  try {
    const t = sessionStorage.getItem('thikana-token') || localStorage.getItem('thikana-token');
    return t ? { Authorization: `Bearer ${t}` } : {};
  } catch (_e) {
    return {};
  }
}
