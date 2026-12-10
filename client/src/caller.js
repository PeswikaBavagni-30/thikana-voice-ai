/**
 * Caller app (/call): a person in an emergency opens this from a QR code or link, picks a
 * language, optionally shares GPS, and talks. Thikana speaks back and asks clarifying
 * questions; the dispatcher sees the live transcript and confirms. After the call the
 * screen shows "help is coming" status pushed from the server.
 *
 * Speech in:  browser Web Speech (live interim text), else server STT (Sarvam/Whisper), else typing.
 * Speech out: server TTS (Sarvam) when configured, else the browser's speechSynthesis.
 * Not connected to 112: this page stands in for an emergency line in the prototype.
 */
import { io } from 'socket.io-client';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ambulanceIcon, formatDistance, formatEta } from './components/ambulanceMarker.js';
import { createVoiceEngine, isSpeechRecognitionSupported } from './voice/voiceEngine.js';

const LANGS = [
  ['hi-IN', 'हिंदी', 'Hindi'],
  ['te-IN', 'తెలుగు', 'Telugu'],
  ['en-IN', 'English', 'English'],
  ['ta-IN', 'தமிழ்', 'Tamil'],
  ['kn-IN', 'ಕನ್ನಡ', 'Kannada'],
];

const STATUS_TEXT = {
  active: ['Talking to Thikana', 'Describe where you are.'],
  pending_dispatcher: ['Dispatcher is checking your location', 'Stay where you are and keep this screen open.'],
  needs_dispatcher: ['A dispatcher is taking over', 'They will contact you. Stay where you are.'],
  dispatcher_confirmed: ['Location confirmed', 'An ambulance is being assigned.'],
  dropped: ['Call ended', 'If you still need help, start a new call.'],
};
const JOB_TEXT = {
  assigned: (u) => `${u} assigned to you`,
  accepted: (u) => `${u} is on the way`,
  arrived: (u) => `${u} has arrived`,
  cancelled: () => 'Ambulance assignment was cancelled; the dispatcher is reassigning',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function renderCallerApp(root) {
  document.body.classList.add('caller-body');
  document.title = 'Thikana — Emergency help';
  const [health, system] = await Promise.all([
    fetch('/api/health').then((r) => r.json()).catch(() => ({})),
    fetch('/api/system').then((r) => r.json()).catch(() => ({})),
  ]);
  const serverStt = health.stt && health.stt !== 'none';
  const serverTts = system.tts && system.tts !== 'browser';
  const browserStt = isSpeechRecognitionSupported();
  const voice = createVoiceEngine();

  const state = { lang: 'hi-IN', callId: null, token: null, location: null, end: false, listening: false, busy: false };

  root.innerHTML = `
    <div class="caller">
      <header class="caller-top">
        <div class="brand-mark" aria-hidden="true">T</div>
        <div style="flex:1">
          <div class="caller-brand">Thikana Emergency</div>
          <div class="caller-sub">Emergency location help · <span id="c-lang-badge">${state.lang}</span></div>
        </div>
        <div id="c-call-meta" class="caller-meta" hidden>
          <span class="live-dot"></span><span id="c-live-badge">Live</span> · <span id="c-timer">00:00</span>
        </div>
      </header>

      <section id="c-start" class="caller-card">
        <h1>Tell us where you are</h1>
        <p class="caller-muted">Speak in your language. Describe landmarks near you: petrol pump, school, temple, junction.</p>
        <div class="caller-langs" role="radiogroup" aria-label="Language">
          ${LANGS.map(([code, native, en]) => `<button type="button" class="caller-lang${code === state.lang ? ' is-on' : ''}" data-lang="${code}" role="radio" aria-checked="${code === state.lang}"><strong>${native}</strong><span>${en}</span></button>`).join('')}
        </div>
        <label class="caller-gps"><input type="checkbox" id="c-gps" /> Share my phone location with the dispatcher</label>
        <div id="c-gps-note" class="caller-muted small"></div>
        <button id="c-call" type="button" class="caller-big">📞 Start emergency call</button>
        <p class="caller-fine">Prototype: not connected to 112. In an emergency, also dial 112.</p>
      </section>

      <section id="c-talk" class="caller-card caller-talk-grid" hidden>
        <div class="caller-main-col">
          <div id="c-stages" class="caller-stages">
            <span class="c-stage is-on" data-s="0">1. Greeting</span>
            <span class="c-stage" data-s="1">2. Emergency</span>
            <span class="c-stage" data-s="2">3. Location</span>
            <span class="c-stage" data-s="3">4. Clarification</span>
            <span class="c-stage" data-s="4">5. Verification</span>
            <span class="c-stage" data-s="5">6. Dispatch</span>
          </div>
          <div id="c-transcript" class="caller-transcript" aria-live="polite"></div>
          <div id="c-prompt" class="caller-prompt"></div>
          <div id="c-options" class="caller-options"></div>
          <div id="c-heard" class="caller-heard" aria-live="polite"></div>
          <button id="c-mic" type="button" class="caller-mic" aria-label="Speak">🎤</button>
          <div id="c-mic-hint" class="caller-muted small">Tap and speak</div>
          <form id="c-type" class="caller-type">
            <input id="c-text" placeholder="Or type here…" autocomplete="off" />
            <button class="btn btn-primary" type="submit">Send</button>
          </form>
        </div>
        <aside id="c-loc-panel" class="caller-loc-panel">
          <div class="clp-title">LIVE LOCATION UNDERSTANDING</div>
          <div class="clp-group"><div class="clp-k">ACCIDENT LOCATION</div><div id="clp-landmark" class="clp-v">Pending…</div></div>
          <div class="clp-group"><div class="clp-k">CALLER LOCATION</div><div id="clp-caller" class="clp-v">Not specified</div></div>
          <div class="clp-group"><div class="clp-k">LOCATION DETAILS</div><div id="clp-details" class="clp-v">—</div></div>
          <div class="clp-group"><div class="clp-k">CONFIRMATION STATUS</div><div id="clp-status" class="clp-v">Pending</div></div>
        </aside>
      </section>

      <section id="c-status" class="caller-card" hidden>
        <div class="caller-pulse">🚑</div>
        <h2 id="c-status-title"></h2>
        <p id="c-status-sub" class="caller-muted"></p>
        <div id="c-job" class="caller-job" hidden></div>
        <div id="c-eta" class="caller-eta" hidden></div>
        <div id="c-map" class="caller-map" hidden></div>
        <div class="caller-muted small">Call ID <span id="c-callid"></span></div>
      </section>
      <div id="c-err" class="caller-err" role="alert"></div>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const errEl = $('#c-err');
  const showErr = (t) => { errEl.textContent = t || ''; };

  root.querySelectorAll('.caller-lang').forEach((b) => b.addEventListener('click', () => {
    state.lang = b.dataset.lang;
    root.querySelectorAll('.caller-lang').forEach((x) => {
      x.classList.toggle('is-on', x === b);
      x.setAttribute('aria-checked', String(x === b));
    });
  }));

  // --- GPS (only with explicit consent) ---
  let watchId = null;
  $('#c-gps').addEventListener('change', (e) => {
    const note = $('#c-gps-note');
    if (!e.target.checked) {
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      state.location = null;
      note.textContent = '';
      return;
    }
    if (!navigator.geolocation) { note.textContent = 'Location is not available on this device.'; return; }
    note.textContent = 'Getting your location…';
    watchId = navigator.geolocation.watchPosition(
      (p) => {
        state.location = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy };
        note.textContent = `Location shared (±${Math.round(p.coords.accuracy)} m).`;
        if (state.callId) post('/api/caller/location', { location: state.location }).catch(() => {});
      },
      () => { note.textContent = 'Could not get your location. You can still describe landmarks.'; },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 }
    );
  });

  async function post(url, body) {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callId: state.callId, token: state.token, ...body }),
    });
    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // --- Speaking: server TTS when available, browser voice otherwise ---
  let audioEl = null;
  async function say(text, onEnd) {
    if (!text) return onEnd?.();
    if (serverTts) {
      try {
        const res = await fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, lang: state.lang }) });
        if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          audioEl?.pause();
          audioEl = new Audio(url);
          audioEl.onended = () => { URL.revokeObjectURL(url); onEnd?.(); };
          audioEl.onerror = () => voice.speak(text, { lang: state.lang, onEnd });
          await audioEl.play();
          return undefined;
        }
      } catch { /* fall through to browser voice */ }
    }
    return voice.speak(text, { lang: state.lang, onEnd });
  }

  // --- Listening ---
  let partialTimer = null;
  function sendPartial(text) {
    clearTimeout(partialTimer);
    partialTimer = setTimeout(() => post('/api/caller/partial', { text }).catch(() => {}), 250);
  }
  function setListening(on) {
    state.listening = on;
    $('#c-mic').classList.toggle('is-on', on);
    $('#c-mic-hint').textContent = on ? 'Listening… speak now' : 'Tap and speak';
  }
  function listen() {
    if (state.end || state.busy) return;
    const handlers = {
      lang: state.lang,
      onInterim: (t) => { $('#c-heard').textContent = t; sendPartial(t); },
      onFinal: ({ transcript, alternatives }) => { setListening(false); send(transcript, alternatives); },
      onSilence: () => { voice.stopListening(); setListening(false); },
      onError: (e) => {
        setListening(false);
        if (e === 'not-allowed') showErr('Microphone blocked. Allow the microphone, or type below.');
      },
      onEnd: () => setListening(false),
    };
    if (browserStt) { setListening(true); voice.startListening(handlers); } else if (serverStt) { setListening(true); voice.startServerListening(handlers); } else {
      $('#c-mic-hint').textContent = 'Voice input is not available in this browser. Please type.';
    }
  }

  let callTimer = null;
  let callSeconds = 0;
  function startTimer() {
    $('#c-call-meta').hidden = false;
    callSeconds = 0;
    clearInterval(callTimer);
    callTimer = setInterval(() => {
      callSeconds += 1;
      const m = String(Math.floor(callSeconds / 60)).padStart(2, '0');
      const s = String(callSeconds % 60).padStart(2, '0');
      $('#c-timer').textContent = `${m}:${s}`;
    }, 1000);
  }
  function addMsg(role, text) {
    if (!text) return;
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const div = document.createElement('div');
    div.className = `c-msg ${role === 'caller' ? 'is-caller' : 'is-disp'}`;
    div.innerHTML = `<div class="c-msg-meta">${role === 'caller' ? 'CALLER' : 'DISPATCHER'} · ${t}</div><div class="c-msg-body">${esc(text)}</div>`;
    const box = $('#c-transcript');
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
  function setStage(idx) {
    root.querySelectorAll('.c-stage').forEach((el) => {
      const s = Number(el.dataset.s);
      el.classList.toggle('is-on', s === idx);
      el.classList.toggle('is-done', s < idx);
    });
  }
  function updateLocPanel(out) {
    if (!out) return;
    const cand = out.candidates?.[0] || out.topCandidate;
    if (cand?.name) $('#clp-landmark').textContent = `${cand.name}${cand.road ? ` (${cand.road})` : ''}`;
    if (out.callerPlace?.name) $('#clp-caller').textContent = out.callerPlace.name;
    const details = [out.parsed?.direction || out.answers?.direction, out.answers?.roadSide, out.answers?.relation].filter(Boolean);
    if (details.length) $('#clp-details').textContent = details.join(' · ');
    $('#clp-status').textContent = out.end ? 'Confirmed' : cand ? 'Awaiting confirmation' : 'Identifying…';
  }

  function showTurn(out) {
    const { prompt, options = [] } = out;
    if (prompt) addMsg('dispatcher', prompt);
    updateLocPanel(out);
    if (out.end) setStage(5);
    else if (out.confirm || /confirm/i.test(prompt || '')) setStage(4);
    else if (out.candidates?.length) setStage(3);
    else if (callSeconds > 0) setStage(2);
    $('#c-prompt').textContent = prompt || '';
    $('#c-options').innerHTML = options.map((o) => `<button type="button" class="caller-opt">${esc(o)}</button>`).join('');
    root.querySelectorAll('.caller-opt').forEach((b) => b.addEventListener('click', () => send(b.textContent)));
  }

  async function send(text, alternatives = []) {
    text = String(text || '').trim();
    if (!text || state.busy) return;
    state.busy = true;
    voice.stopListening();
    addMsg('caller', text);
    $('#c-heard').textContent = `“${text}”`;
    showErr('');
    try {
      const out = await post('/api/caller/turn', { text, alternatives, location: state.location });
      state.busy = false;
      showTurn(out);
      if (out.end) {
        state.end = true;
        say(out.prompt);
        return showStatus();
      }
      say(out.prompt, listen);
    } catch (e) {
      state.busy = false;
      showErr(`Could not reach Thikana (${e.message}). Try again.`);
    }
  }

  $('#c-mic').addEventListener('click', () => {
    if (state.listening) { voice.finishListening(); setListening(false); } else { voice.stopSpeaking(); audioEl?.pause(); listen(); }
  });
  $('#c-type').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $('#c-text').value;
    $('#c-text').value = '';
    send(t);
  });

  $('#c-call').addEventListener('click', async () => {
    $('#c-call').disabled = true;
    showErr('');
    try {
      const res = await fetch('/api/caller/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: state.lang, location: state.location }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      Object.assign(state, { callId: data.callId, token: data.token });
      sessionStorage.setItem('thikana-caller', JSON.stringify({ callId: data.callId, token: data.token, lang: state.lang }));
      $('#c-start').hidden = true;
      $('#c-talk').hidden = false;
      $('#c-lang-badge').textContent = state.lang;
      startTimer();
      setStage(0);
      connectSocket();
      showTurn({ prompt: data.prompt });
      say(data.prompt, listen);
    } catch (e) {
      $('#c-call').disabled = false;
      showErr(`Could not start the call: ${e.message}`);
    }
  });

  // --- "Help is coming" status (push + slow poll fallback) ---
  let socket = null;
  function connectSocket() {
    socket = io({ path: '/socket.io', auth: { role: 'caller', callId: state.callId, callerToken: state.token } });
    socket.on('caller:update', renderStatus);
    socket.on('caller:ambulance', showAmbulance);
  }

  // Live map: the confirmed landmark + the caller's own ambulance moving toward it.
  let cmap = null;
  let ambMarker = null;
  let destKey = '';
  function ensureMap(dest) {
    const el = $('#c-map');
    if (!dest || !Number.isFinite(dest.lat)) return;
    el.hidden = false;
    if (!cmap) {
      cmap = L.map(el, { zoomControl: false }).setView([dest.lat, dest.lon], 14);
      L.tileLayer('/tiles/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(cmap);
    }
    const key = `${dest.lat},${dest.lon}`;
    if (key !== destKey) {
      destKey = key;
      L.circleMarker([dest.lat, dest.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#ef4444', fillOpacity: 1 })
        .addTo(cmap).bindTooltip('Your location (landmark reference)');
    }
  }
  let lastDest = null;
  function showAmbulance(a) {
    if (!a || $('#c-status').hidden) return;
    if (lastDest) ensureMap(lastDest);
    if (cmap && Number.isFinite(a.lat)) {
      if (!ambMarker) {
        ambMarker = L.marker([a.lat, a.lon], { icon: ambulanceIcon() }).addTo(cmap);
        if (lastDest) cmap.fitBounds(L.latLngBounds([[a.lat, a.lon], [lastDest.lat, lastDest.lon]]).pad(0.3));
      } else {
        ambMarker.setLatLng([a.lat, a.lon]);
      }
    }
    const etaEl = $('#c-eta');
    if (a.etaSeconds != null) {
      etaEl.hidden = false;
      etaEl.textContent = a.distanceMeters < 80 ? 'Ambulance is arriving now' : `Ambulance in about ${formatEta(a.etaSeconds)} · ${formatDistance(a.distanceMeters)}`;
    }
  }
  function renderStatus(v) {
    if (!v || $('#c-status').hidden) return;
    const [title, sub] = STATUS_TEXT[v.status] || STATUS_TEXT.active;
    $('#c-status-title').textContent = title;
    $('#c-status-sub').textContent = v.confirmed ? `Near ${v.confirmed.name}. ${sub}` : sub;
    if (v.confirmed) { lastDest = v.confirmed; ensureMap(v.confirmed); }
    if (v.job?.status === 'arrived') { $('#c-eta').hidden = false; $('#c-eta').textContent = 'Ambulance has arrived'; }
    const jobEl = $('#c-job');
    if (v.job) {
      const eta = v.job.etaSeconds && v.job.status === 'accepted' ? ` · about ${Math.max(1, Math.round(v.job.etaSeconds / 60))} min` : '';
      jobEl.hidden = false;
      jobEl.textContent = `${(JOB_TEXT[v.job.status] || JOB_TEXT.assigned)(v.job.unitLabel)}${eta}`;
      if (v.job.status === 'accepted') $('#c-status-sub').textContent = 'Stay where you are. Wave when you see the ambulance.';
    } else {
      jobEl.hidden = true;
    }
  }
  async function refreshStatus() {
    const v = await fetch(`/api/caller/status?callId=${encodeURIComponent(state.callId)}&token=${encodeURIComponent(state.token)}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    renderStatus(v);
    if (v?.job?.unitLocation && ['assigned', 'accepted'].includes(v.job.status)) {
      showAmbulance({ ...v.job.unitLocation, etaSeconds: v.job.etaSeconds, distanceMeters: v.job.distanceMeters });
    }
  }
  function showStatus() {
    $('#c-talk').hidden = true;
    $('#c-status').hidden = false;
    $('#c-callid').textContent = state.callId;
    refreshStatus();
    socket?.on('connect', refreshStatus);
    setInterval(refreshStatus, 10000);
  }

  // Resume after an accidental refresh.
  try {
    const saved = JSON.parse(sessionStorage.getItem('thikana-caller') || 'null');
    if (saved?.callId) {
      Object.assign(state, saved);
      const v = await fetch(`/api/caller/status?callId=${encodeURIComponent(saved.callId)}&token=${encodeURIComponent(saved.token)}`).then((r) => (r.ok ? r.json() : null));
      if (v && v.step === 'done') {
        state.end = true;
        $('#c-start').hidden = true;
        connectSocket();
        showStatus();
      } else {
        sessionStorage.removeItem('thikana-caller');
        Object.assign(state, { callId: null, token: null });
      }
    }
  } catch { /* fresh start */ }
}
