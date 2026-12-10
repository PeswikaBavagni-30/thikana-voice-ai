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
      <div id="pm-prompt" class="pm-prompt" hidden></div>
      <div id="pm-opts" class="pm-opts"></div>
      <button id="pm-btn" class="pm-btn" type="button" ${canSpeak ? '' : 'disabled'}>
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

  const sendFinal = (text) => {
    const detected = detectCallerLang(text);
    if (detected && detected !== lang) {
      lang = detected;
      $('#pm-langsel').value = lang;
      localStorage.setItem('thikana-mic-lang', lang);
    }
    $('#pm-heard').textContent = text;
    $('#pm-opts').innerHTML = '';
    const wasAwaiting = awaiting;
    awaiting = null;
    send(text, true);
    if (!wasAwaiting && /^\s*(hello|hi|hey|namaste|namaskaram|vanakkam|namaskara|హలో|హాయ్|నమస్కారం|నమస్తే|हेलो|हाय|नमस्ते)\s*[.!?]*\s*$/i.test(text)) {
      const greet = lang === 'te-IN' ? 'నమస్కారం! థికానా ఎమర్జెన్సీ హెల్ప్‌లైన్‌కు స్వాగతం. మీకు ఎలా సహాయం చేయగలను?'
        : lang === 'hi-IN' ? 'नमस्ते! ठिकाना इमरजेंसी हेल्पलाइन में आपका स्वागत है। मैं आपकी क्या मदद कर सकता हूँ?'
        : 'Namaste! Welcome to Thikana Emergency Helpline. How can I help you?';
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = greet;
      voice.speak(greet, { lang, onEnd: () => { if (canSpeak) listen(); } });
    }
  };

  const setListening = (on) => {
    listening = on;
    $('#pm-btn').classList.toggle('is-on', on);
    $('#pm-label').textContent = on ? 'Listening… tap when done' : awaiting ? 'Tap to answer' : 'Tap and speak';
  };

  function listen() {
    if (!canSpeak) return;
    $('#pm-heard').textContent = '';
    setListening(true);
    voice.startListening({
      lang,
      // Answers are short ("yes", "Bengaluru side"): finish sooner than a full description.
      pauseMs: awaiting ? 1500 : 2500,
      onInterim: (t) => { $('#pm-heard').textContent = t; send(t, false); },
      onFinal: ({ transcript }) => { setListening(false); sendFinal(transcript); },
      onSilence: () => { voice.stopListening(); setListening(false); setState('Didn’t hear anything. Tap and speak again.', 'warn'); },
      onError: (e) => {
        setListening(false);
        setState(e === 'not-allowed' ? 'Microphone blocked. Allow it in the browser settings, or type below.' : 'Voice stopped. Tap to try again.', 'bad');
      },
      onEnd: () => setListening(false),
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
      awaiting = m.kind === 'question' || m.kind === 'yesno' ? m : null;
      $('#pm-prompt').hidden = false;
      $('#pm-prompt').textContent = m.text;
      $('#pm-prompt').className = `pm-prompt pm-${m.kind}`;
      const opts = m.kind === 'yesno' ? ['Yes', 'No'] : m.options || [];
      $('#pm-opts').innerHTML = opts.map((o) => `<button type="button" class="pm-opt" data-v="${esc(o)}">${esc(o)}</button>`).join('');
      $('#pm-opts').querySelectorAll('.pm-opt').forEach((b) => b.addEventListener('click', () => {
        voice.stopListening();
        setListening(false);
        sendFinal(b.getAttribute('data-v'));
      }));
      voice.stopListening();
      setListening(false);
      setState(awaiting ? 'Thikana is asking you…' : 'Thikana', 'ok');
      voice.speak(m.text, { lang: m.lang || lang, onEnd: () => { if (awaiting) listen(); } });
    });
  }

  $('#pm-btn').addEventListener('click', () => {
    if (listening) { voice.finishListening(); return; }
    voice.stopSpeaking();
    listen();
  });

  $('#pm-type').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('#pm-text').value.trim();
    if (!t) return;
    $('#pm-text').value = '';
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
