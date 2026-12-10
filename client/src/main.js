import { mountAmbulancePanel } from './components/ambulancePanel.js';
import { detectCallerLang } from './voice/detectLang.js';
import { buildReadback } from './voice/readback.js';
import { line as scriptLine } from './voice/callScript.js';
import { LANGS as CALL_LANGS } from './voice/callScript.js';
import './styles/theme.css';
import { connectRealtime, currentUser, ensureLogin, logout } from './session.js';
import { renderCallerApp } from './caller.js';
import { renderErss } from './erss.js';
import { renderAnalytics } from './analytics.js';
import { renderAdmin } from './admin.js';
import { openCallerQr } from './components/callerQr.js';
import { autoPairPhoneMic, openPhoneMicPairing, phoneMicCode, renderPhoneMic, sayOnPhone } from './phoneMic.js';
import { renderDriverDashboard, renderSharedDriverLink } from './driver.js';
import { buildDriverDirections, mountBottomBar } from './components/bottomBar.js';
import { mountControlsPanel } from './components/controlsPanel.js';
import { mountMapView } from './components/mapView.js';
import { mountStatusPanel } from './components/statusPanel.js';
import { mountLiveCallsPanel } from './components/liveCallsPanel.js';
import {
  createVoiceEngine,
  isSpeechRecognitionSupported,
} from './voice/voiceEngine.js';
import {
  classifyYesNo,
  evaluateSpeechQuality,
  formatReadback,
  matchClarificationSpeech,
} from './voice/voiceHelpers.js';
import { renderLanding } from './landing.js';
import { parseCommands } from './voice/commands.js';
import { extrasForDispatch } from './voice/roadExtras.js';
const roadDetail = () => (window.__thikanaRoadExtras ? extrasForDispatch(window.__thikanaRoadExtras) : '');
import {
  GREETING,
  buildDriverLink,
  confirmPinPrompt,
  dispatcherConfirmedLine,
  firstAidLine,
  line,
} from './voice/callScript.js';

async function bootstrapApp() {
  const root = document.querySelector('#app');
  if (!root) return;

  const urlParams = new URLSearchParams(window.location.search);
  if (window.location.pathname.startsWith('/analytics')) {
    await renderAnalytics(root);
    return;
  }
  if (window.location.pathname.startsWith('/admin')) {
    await renderAdmin(root);
    return;
  }
  if (window.location.pathname.startsWith('/erss')) {
    await renderErss(root);
    return;
  }
  if (window.location.pathname.startsWith('/mic')) {
    renderPhoneMic(root);
    return;
  }
  if (window.location.pathname.startsWith('/call')) {
    await renderCallerApp(root);
    return;
  }
  if (window.location.pathname.startsWith('/driver')) {
    renderDriverDashboard(root, { user: null });
    return;
  }
  if (window.location.pathname === '/' && urlParams.get('driver') !== '1') {
    renderLanding(root);
    return;
  }
  if (urlParams.get('driver') === '1') {
    renderSharedDriverLink(root, urlParams);
    return;
  }

  await ensureLogin({ role: 'dispatcher', title: 'Thikana Dispatcher' });
  const sessionUser = currentUser();
  const realtime = connectRealtime({
    role: 'dispatcher',
    onStatus: (online) => document.querySelector('#rt-pill')?.classList.toggle('is-warn', !online),
  });

  const health = await fetch('/api/health')
    .then((r) => r.json())
    .catch(() => ({}));
  const serverStt = health?.stt || 'none';

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <a href="/" class="brand-mark" aria-label="Home" style="text-decoration:none;color:#fff">T</a>
        <div>
          <div class="brand-name">THIKANA</div>
        </div>
      </div>
      <nav class="tabs" aria-label="Views">
        <a class="tab is-active" href="/console">Dispatcher</a>
        <details class="more-menu">
          <summary class="tab">More ▾</summary>
          <div class="more-pop">
            <button id="phone-mic-btn" class="more-item" type="button" title="Speak on your phone; the words appear here">Phone mic</button>
            <button id="caller-qr-btn" class="more-item" type="button" hidden>Caller QR</button>
            <button id="demo-btn" type="button" class="more-item" hidden>Demo controls</button>
            <a class="more-item" href="/analytics" target="_blank" rel="noopener" hidden>Analytics ↗</a>
            <a class="more-item" href="/erss" target="_blank" rel="noopener" hidden>112 receiver (mock) ↗</a>
            <a class="more-item" href="/admin" target="_blank" rel="noopener" hidden>Corridors (add a road) ↗</a>
            <label class="more-item theme-pick" hidden>Theme <select id="theme-select">
              <option value="navy">Navy + Blue</option><option value="teal">Teal medical</option>
              <option value="graphite">Graphite + Indigo</option><option value="light">Light (projector)</option>
              <option value="classic">Classic red</option></select></label>
            <div class="more-status" hidden><span id="sys-pill" class="sys-pill"><span class="dot"></span><span id="sys-pill-text">Connecting…</span></span></div>
          </div>
        </details>
      </nav>
      <form id="cmd-bar" class="cmd-bar" autocomplete="off" title="Dispatcher voice commands: click here (or Ctrl+K), hold your Wispr Flow key and speak">
        <span class="cmd-ic">🎙️</span>
        <input id="cmd-input" placeholder="Speak a command with Wispr Flow… e.g. “confirm location and assign ambulance A”" aria-label="Dispatcher command" />
        <span id="cmd-out" class="cmd-out" role="status"></span>
      </form>
      <div class="topbar-right">
        <span id="header-urgent-badge" class="urgent-flag" hidden>URGENT CALL</span>
        <span id="rt-pill" class="sys-pill" title="Live updates"><span class="dot"></span>System online</span>
        <button id="mute-voice-btn" type="button" class="icon-btn" title="Mute the assistant's voice">🔊 Voice on</button>
        ${sessionUser ? `<button id="logout-btn" type="button" class="icon-btn" title="Log out">${sessionUser.name.replace(/[<>&"']/g, '')} · Log out</button>` : ''}
      </div>
    </header>
    <section class="ops-strip" aria-label="Operations summary">
      <div class="ops-incident" id="ops-incident" data-stage="idle">
        <span class="ops-label">Active emergency</span>
        <b id="ops-title">No active incident</b>
        <span id="ops-sub" class="ops-sub">Waiting for a call</span>
      </div>
      <div class="ops-stat"><b id="ops-calls">0</b><span>Live calls</span></div>
      <div class="ops-stat"><b id="ops-units">–</b><span>Ambulances available</span></div>
      <div class="ops-stat"><b id="ops-pending">0</b><span>Awaiting driver</span></div>
      <div class="ops-stat"><b id="ops-enroute">0</b><span>En route</span></div>
    </section>
    <div id="prototype-note-banner" class="sample-banner" hidden></div>
    <div id="global-error-banner" class="error-banner" role="alert" hidden></div>

    <main class="console-grid">
      <aside class="col calls-col">
        <button id="calls-mini" class="calls-mini" type="button" title="Phone calls (none right now)"><span class="calls-mini-icon">📞</span><b id="calls-mini-count">0</b><small>Calls</small></button>
        <div id="live-calls-panel" class="panel panel-fill" hidden></div>
        <section id="live-call" class="panel live-call" aria-label="Live call">
          <div class="lc-head">
            <h2 class="panel-title">📞 Live call</h2>
            <button id="lc-new" type="button" class="btn btn-sm">New call</button>
          </div>
          <div id="lc-timer" class="lc-timer is-idle"><span>⏱ Call → assigned</span><b id="lc-time">0:00</b></div>
          <div class="lc-who" aria-label="Who is speaking">
            <span class="who who-caller" data-who="caller"><i class="wave"><b></b><b></b><b></b><b></b></i>Caller</span>
            <span class="who who-thikana" data-who="thikana"><i class="wave"><b></b><b></b><b></b><b></b></i>Thikana</span>
            <span class="who who-dispatcher" data-who="dispatcher"><i class="wave"><b></b><b></b><b></b><b></b></i>Wispr</span>
            <span class="who who-driver" data-who="driver"><i class="wave"><b></b><b></b><b></b><b></b></i>Driver</span>
          </div>
          <div id="lc-chat" class="lc-chat"><p class="lc-empty">Waiting for a call…<br><small>Scan the phone QR (📱 Phone mic) and say hello.</small></p></div>
        </section>
      </aside>
      <section id="map-panel" class="col col-map" aria-label="Map"></section>
      <aside class="col col-scroll" id="flow-col">
        <nav id="flow-steps" class="flow" aria-label="Call progress">
          <button type="button" data-step="1" data-target="controls-panel"><i>1</i>Caller</button>
          <button type="button" id="loc-box" data-step="2" data-target="loc-panel" class="is-empty"><i>2</i>Location</button>
          <button type="button" data-step="2" data-target="result-panel" hidden><i>2</i>Location</button>
          <button type="button" data-step="3" data-target="bottom-bar-mount"><i>3</i>Ambulance</button>
          <button type="button" data-step="4" data-target="bottom-bar-mount" hidden><i>4</i>Driver</button>
        </nav>
        <div id="controls-panel" class="panel"></div>
        <div id="result-panel" class="panel" hidden></div>
        <div id="loc-panel" class="panel step-hidden">
          <div class="panel-head"><h2 class="panel-title"><span class="step-num">2</span>Location</h2><span id="loc-panel-badge" class="badge">Pinned</span></div>
          <dl id="loc-panel-rows" class="loc-rows"></dl>
        </div>
        <div id="bottom-bar-mount"></div>
      </aside>
    </main>
    <div id="status-panel" hidden></div>
    <div id="case-close" class="case-close" role="status" hidden>
      <div id="case-summary" class="case-sum"></div>
      <span id="case-close-text">Ambulance arrived. Case closed.</span>
      <button id="case-close-now" type="button" class="btn btn-sm btn-danger">New call now</button>
      <button id="case-close-keep" type="button" class="btn btn-sm btn-ghost">Keep open</button>
    </div>
  `;

  // ---- Live call: who is speaking + call→assigned clock ----
  const whoTimers = {};
  function speaking(who, ms = 1500) {
    if (!who) return;
    const chip = root.querySelector(`.lc-who [data-who="${who}"]`);
    if (!chip) return;
    chip.classList.add('on');
    clearTimeout(whoTimers[who]);
    whoTimers[who] = setTimeout(() => chip.classList.remove('on'), ms);
  }
  const callClock = (() => {
    let t0 = null;
    let tick = null;
    const el = () => root.querySelector('#lc-time');
    const box = () => root.querySelector('#lc-timer');
    const fmt = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
    return {
      start() {
        if (t0 || box()?.classList.contains('is-done')) return;
        t0 = Date.now();
        box()?.classList.remove('is-idle');
        tick = setInterval(() => { if (el()) el().textContent = fmt(Date.now() - t0); }, 250);
      },
      stop() {
        if (!t0) return;
        clearInterval(tick);
        if (el()) el().textContent = fmt(Date.now() - t0);
        box()?.classList.add('is-done');
        box().querySelector('span').textContent = '✓ Ambulance assigned in';
        t0 = null;
      },
      reset() {
        clearInterval(tick);
        t0 = null;
        const b = box();
        if (!b) return;
        b.className = 'lc-timer is-idle';
        b.querySelector('span').textContent = '⏱ Call → assigned';
        el().textContent = '0:00';
      },
    };
  })();
  // Dispatcher talking through Wispr Flow = text landing in one of the voice boxes.
  root.addEventListener('input', (e) => {
    if (e.target?.matches?.('#cmd-input, #ask-caller-input, #radio-input')) speaking('dispatcher', 1200);
  });
  document.addEventListener('input', (e) => {
    if (e.target?.matches?.('#ask-caller-input, #radio-input')) speaking('dispatcher', 1200);
  });

  const urgentHeaderEl = root.querySelector('#header-urgent-badge');
  const muteBtn = root.querySelector('#mute-voice-btn');
  const noteBannerEl = root.querySelector('#prototype-note-banner');
  const errorBannerEl = root.querySelector('#global-error-banner');
  const voice = createVoiceEngine();
  const speechSupported = isSpeechRecognitionSupported();

  const state = {
    dataset: null,
    parsed: null,
    answers: {},
    clarificationHistory: [],
    candidates: [],
    supportingReferences: [],
    insufficientEvidence: false,
    clarification: null,
    selectedIndex: 0,
    activeCallId: null,
    activeCallStatus: null,
    locked: false,
    muted: false,
    listening: false,
    voicePhase: 'idle',
    readbackText: null,
    uncertainMessage: null,
    voiceRetries: 0,
    lang: 'te-IN',
    phoneLocation: null,
    callerPlace: null, // where the caller is, when they said it ("guard at M5 Mall")
    engine: speechSupported ? 'browser' : 'server',
    transcript: '',
  };

  function voiceAvailable() {
    return state.engine === 'server' ? serverStt !== 'none' : speechSupported;
  }

  let mapView;
  let controlsPanel;
  let bottomBar;
  let ambulancePanel = null;
  let recoIncident = null;
  let recoKey = null;
  let lastReco = null;
  let statusPanel;

  function showFriendlyError(message) {
    if (!message) {
      errorBannerEl.hidden = true;
      errorBannerEl.textContent = '';
      return;
    }
    errorBannerEl.hidden = false;
    errorBannerEl.textContent = message;
  }

  async function apiJson(url, options = {}) {
    try {
      const res = await fetch(url, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(options.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Server error (HTTP ${res.status})`);
      }
      showFriendlyError('');
      return data;
    } catch (error) {
      const friendly =
        error.message && !error.message.includes('Failed to fetch')
          ? `Request failed: ${error.message}`
          : 'Could not reach the dispatch server. Please check your connection and try again.';
      showFriendlyError(friendly);
      return null;
    }
  }

  muteBtn.addEventListener('click', () => {
    state.muted = !state.muted;
    muteBtn.classList.toggle('is-muted', state.muted);
    muteBtn.textContent = state.muted ? '🔇 Voice off' : '🔊 Voice on';
    if (state.muted) {
      voice.stopSpeaking();
    }
  });

  function hasConfidentPin() {
    return (
      !state.insufficientEvidence &&
      state.candidates.length > 0 &&
      typeof state.candidates[0].confidence === 'number' &&
      state.candidates[0].confidence >= 0.4
    );
  }
  function syncUI() {
    urgentHeaderEl.hidden = !state.parsed?.urgent;
    controlsPanel.renderParsedClues(state.parsed);
    controlsPanel.renderReadback(null);
    controlsPanel.renderUncertain(state.uncertainMessage, state.supportingReferences);
    controlsPanel.renderClarification(state.clarification);

    const showCandidates =
      state.locked || hasConfidentPin() || state.clarification?.exhausted || state.callerConfirmed ? state.candidates : [];
    const visibleCandidates = state.insufficientEvidence || state.pinsHidden ? [] : showCandidates;

    controlsPanel.renderCandidates(visibleCandidates, state.selectedIndex, state.locked);
    mapView.setCandidates(visibleCandidates, state.selectedIndex, state.locked);
    mapView.setCallerPlace(state.callerPlace);

    const activeCand = visibleCandidates[state.selectedIndex] || visibleCandidates[0] || null;
    {
      const ok = activeCand && Number.isFinite(activeCand.lat);
      const box = root.querySelector('#loc-box');
      box.classList.toggle('is-empty', !ok);
      const panel = root.querySelector('#loc-panel');
      panel.classList.toggle('step-hidden', !ok);
      if (ok) {
        const e = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
        const dir = state.parsed?.direction && state.parsed.direction !== 'highway' ? state.parsed.direction : null;
        const rows = [
          ['Landmark', activeCand.name],
          ['Road', activeCand.roadName || state.dataset?.road?.name],
          ['Map label', activeCand.osmName && activeCand.osmName !== activeCand.name ? activeCand.osmName : null],
          ['Direction', dir],
          ['Road detail', roadDetail() || null],
          ['Coordinates', `${activeCand.lat.toFixed(5)}, ${activeCand.lon.toFixed(5)}`],
          ['Uncertainty', activeCand.radiusMeters ? `±${activeCand.radiusMeters} m` : null],
          ['Caller was at', state.callerPlace?.name],
        ].filter(([, v]) => v);
        root.querySelector('#loc-panel-rows').innerHTML = rows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join('');
        // The same answer, on the map itself: no scrolling to see where the ambulance goes.
        let ov = root.querySelector('#map-loc-card');
        if (!ov) {
          ov = document.createElement('button');
          ov.type = 'button';
          ov.id = 'map-loc-card';
          ov.className = 'map-loc-card';
          root.querySelector('#map-panel')?.appendChild(ov);
          ov.addEventListener('click', () => mapView.focus?.(Number(ov.dataset.lat), Number(ov.dataset.lon)));
        }
        const bits = [activeCand.name, activeCand.roadName || state.dataset?.road?.name, dir ? `towards ${String(dir).replace(/\s*side$/i, '')}` : null, roadDetail() || null].filter(Boolean);
        ov.innerHTML = `<span class="mlc-badge ${state.locked ? 'ok' : ''}">${state.locked ? '✓ Confirmed' : '📍 Pinned'}</span><b>${e(bits[0])}</b><span>${bits.slice(1).map(e).join(' · ')}</span>`;
        ov.dataset.lat = activeCand.lat;
        ov.dataset.lon = activeCand.lon;
        ov.hidden = false;
        const badge = root.querySelector('#loc-panel-badge');
        badge.textContent = state.locked ? 'Confirmed' : 'Pinned';
        badge.className = `badge ${state.locked ? 'badge-ok' : 'badge-blue'}`;
        panel.dataset.lat = activeCand.lat;
        panel.dataset.lon = activeCand.lon;
      }
    }
    const directionsText =
      state.locked && activeCand
        ? buildDriverDirections({
            parsed: state.parsed,
            candidate: activeCand,
            road: state.dataset?.road,
          }) + (roadDetail() ? ` Road detail: ${roadDetail()}.` : '')
        : '';

    bottomBar.updateState({
      hasCandidates: visibleCandidates.length > 0,
      locked: state.locked,
      directionsText,
      candidate: activeCand,
      shareUrl:
        state.locked && activeCand
          ? buildDriverLink({ origin: window.location.origin, candidate: activeCand, directions: directionsText })
          : '',
    });
    syncRecommendation(activeCand);
    syncOps(activeCand);
  }

  /** Header strip + right-column steps: one place that says where this call is. */
  const flowCol = root.querySelector('#flow-col');
  const opsEl = { box: root.querySelector('#ops-incident'), title: root.querySelector('#ops-title'), sub: root.querySelector('#ops-sub') };
  let lastStage = 0;
  let jobStatus = null;
  function syncOps(activeCand) {
    const located = (state.candidates || []).length > 0;
    let stage = 1;
    if (state.parsed || located || state.convo) stage = 1;
    if (located || state.clarification?.needed) stage = 2;
    if (state.locked) stage = 3;
    if (state.locked && state.currentJobId) stage = 4;

    const name = activeCand?.name || state.candidates?.[0]?.name || '';
    const title = !state.parsed && !located && !state.convo ? 'No active incident'
      : state.locked ? `Incident at ${name}`
      : name ? `Locating: near ${name}` : 'Locating the incident';
    const sub = {
      1: state.convo || state.parsed ? 'Listening to the caller' : 'Waiting for a call',
      2: state.clarification?.needed ? 'Asking the caller a question' : 'Awaiting dispatcher confirmation',
      3: 'Location confirmed · choose an ambulance',
      4: { assigned: 'Ambulance assigned · waiting for driver', accepted: 'Ambulance en route', arrived: 'Ambulance arrived' }[jobStatus] || 'Ambulance assigned',
    }[stage];
    opsEl.title.textContent = title;
    opsEl.sub.textContent = sub;
    opsEl.box.dataset.stage = !state.parsed && !located && !state.convo ? 'idle' : state.locked ? (stage === 4 ? 'done' : 'confirmed') : 'active';

    for (const b of root.querySelectorAll('#flow-steps button')) {
      const n = Number(b.dataset.step);
      b.classList.toggle('is-now', n === stage);
      b.classList.toggle('is-done', n < stage);
    }
    // Step by step: only the caller box at first; Location opens once the caller has spoken,
    // Dispatch once there is a pin. Earlier steps fold to a one-line summary (click to reopen).
    const started = Boolean(state.parsed || located || state.convo || state.clarification?.needed);
    root.querySelector('#result-panel').classList.toggle('step-hidden', !started);
    root.querySelector('#bottom-bar-mount').classList.toggle('step-hidden', !located);
    const sumOf = (id, txt) => {
      const h = root.querySelector(`#${id} .panel-head`);
      if (h) h.dataset.sum = txt ? (txt.length > 48 ? `${txt.slice(0, 47)}…` : txt) : '';
    };
    sumOf('controls-panel', state.transcript || '');
    sumOf('result-panel', name);
    // Progressive detail: once the pin is confirmed, the caller and location panels fold away.
    if (stage !== lastStage) {
      const fold = stage >= 3;
      root.querySelector('#controls-panel').classList.toggle('is-folded', fold);
      root.querySelector('#result-panel').classList.toggle('is-folded', fold);
      if (stage >= 3 && lastStage < 3) root.querySelector('#bottom-bar-mount')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      lastStage = stage;
    }
  }

  /** After the pin is confirmed: rank nearby ambulances by road ETA (demo fleet). */
  async function loadRecommendation(cand) {
    if (!ambulancePanel) return;
    ambulancePanel.setLoading();
    const key = recoKey;
    try {
      const res = await fetch('/api/ambulances/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callId: state.activeCallStatus === 'dispatcher_confirmed' ? state.activeCallId : null,
          destination: { lat: cand.lat, lon: cand.lon, name: cand.name },
          direction: state.parsed?.direction || null,
          critical: Boolean(state.parsed?.urgent),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (key !== recoKey) return; // pin changed meanwhile
      if (!res.ok) { ambulancePanel.setError(body.error || `Could not rank ambulances (HTTP ${res.status}).`); return; }
      recoIncident = body.incident;
      lastReco = body;
      ambulancePanel.setResult(body);
      if (state.currentJobId) ambulancePanel.setAssigned(true);
      const best = (body.candidates || []).find((c) => c.id === body.recommended);
      mapView.setRecommendation(best || null, body.incident);
    } catch (_e) {
      if (key === recoKey) ambulancePanel.setError('Could not reach the server.');
    }
  }

  function syncRecommendation(activeCand) {
    if (state.locked && activeCand) {
      const key = `${activeCand.lat},${activeCand.lon}`;
      if (key !== recoKey) { recoKey = key; loadRecommendation(activeCand); }
    } else if (recoKey) {
      recoKey = null;
      recoIncident = null;
      ambulancePanel?.clear();
      mapView.setRecommendation(null);
    }
  }

  function speakPrompt(text, onAfterSpeak) {
    voice.speak(text, {
      lang: state.lang,
      muted: state.muted,
      onEnd: onAfterSpeak,
    });
  }

  function startPhaseListening(phase) {
    if (!voiceAvailable()) return;
    state.voicePhase = phase;
    state.listening = true;
    controlsPanel.setListeningState(true);

    const listenFn = state.engine === 'server' ? voice.startServerListening : voice.startListening;
    listenFn({
      lang: state.lang,
      pauseMs: phase === 'capture' ? 2500 : 1300,
      onInterim: (interim) => {
        if (phase === 'capture') {
          controlsPanel.setTranscriptText(interim);
        }
        controlsPanel.setVoiceStatus(`Listening: "${interim}"`, 'listening');
      },
      onSilence: () => {
        controlsPanel.setVoiceStatus('Aap boliye, main sun raha hoon.', 'warn');
        speakPrompt('Aap boliye, main sun raha hoon.');
      },
      onFinal: async ({ transcript, confidence, alternatives = [] }) => {
        state.alternatives = alternatives;
        state.listening = false;
        controlsPanel.setListeningState(false);

        if (phase === 'capture') {
          await handleVoiceCaptureFinal(transcript, confidence);
        } else if (phase === 'readback') {
          await handleVoiceReadbackFinal(transcript);
        } else if (phase === 'clarify') {
          await handleVoiceClarifyFinal(transcript);
        } else if (phase === 'confirm') {
          await handleVoiceConfirmFinal(transcript);
        }
      },
      onError: (err) => {
        state.listening = false;
        controlsPanel.setListeningState(false);
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          controlsPanel.setVoiceStatus(
            'Microphone permission denied — please use the typing box.',
            'warn'
          );
          controlsPanel.focusTypingBox();
        } else {
          controlsPanel.setVoiceStatus(
            'Voice input paused. You can speak again or use the typing box.',
            'warn'
          );
        }
      },
      onEnd: () => {
        state.listening = false;
        controlsPanel.setListeningState(false);
      },
    });
  }

  /**
   * Phase 4: shows how the location was found (named place / relative landmark / both, and
   * which corridor) and switches the map when the caller is on a different corridor.
   */
  async function applyRoute(route) {
    if (!route) return;
    const c = route.corridor;
    if (c?.id && c.id !== state.corridorId) {
      const data = await fetch(`/api/data?corridor=${encodeURIComponent(c.id)}`).then((r) => r.json()).catch(() => null);
      if (data?.road) {
        state.corridorId = c.id;
        state.dataset = data;
        mapView.setDataset(data);
      }
    }
    const host = root.querySelector('#result-panel');
    let el = host.querySelector('#route-note');
    el?.remove();
    return;
    if (!el) {
      el = document.createElement('div');
      el.id = 'route-note';
      el.className = 'route-note';
      host.prepend(el);
    }
    const how = {
      named: '📍 Named place (geocoder)',
      relative: '🧭 Relative landmark (corridor resolver)',
      anchor_offset: '🧭 Spot before/after a landmark, by direction',
      both: '📍🧭 Named place + relative landmark',
      none: '❔ No landmark yet',
    }[route.mode] || '';
    const via = { gps: 'caller GPS', named_road: 'road named by caller', direction_label: 'direction words', place: 'named place', chosen: 'chosen', only: 'only corridor', default: 'default' }[c?.method] || '';
    el.textContent = c ? `${how} · ${c.name}${c.city ? `, ${c.city}` : ''}${via ? ` (${via})` : ''}` : `${how} · Corridor unknown: ask which highway or town`;
  }

  async function applyResolutionResult(resolved, fromVoice) {
    if (!resolved) return;
    if (state.locked && state.activeCallStatus === 'dispatcher_confirmed') {
      return; // Stale resolution must never overwrite a newer dispatcher confirmation.
    }
    await applyRoute(resolved.route);
    state.candidates = resolved.candidates || [];
    // Show the place by the name the caller used ("Electronic City Toll Plaza"), not the raw
    // map label ("Elevated Section/ Electronic City"). The map label stays as osmName.
    {
      const said = resolved.route?.placeQuery;
      const top = state.candidates[0];
      if (said && top && top.relevanceClass === 'geocoded' && !top.osmName) {
        const nice = said.replace(/^(the|a)\s+/i, '').replace(/\b\p{L}/gu, (c) => c.toUpperCase());
        state.candidates = [{ ...top, osmName: top.name, name: nice }, ...state.candidates.slice(1)];
      }
    }
    state.callerPlace = resolved.callerPlace || null;
    state.placeQuery = resolved.route?.placeQuery || null;
    renderConvoLog();
    state.unconfirmed = resolved.unconfirmed || [];
    if (resolved.parsed) state.parsed = resolved.parsed; // carries an answered direction
    if (resolved.answers) state.answers = resolved.answers;
    if (resolved.clarificationHistory) state.clarificationHistory = resolved.clarificationHistory;
    state.supportingReferences = resolved.supportingReferences || [];
    state.insufficientEvidence = Boolean(resolved.insufficientEvidence);
    state.clarification = null;

    if (state.convo) {
      convoNext();
      return;
    }

    const noEvidence = state.insufficientEvidence;

    if (state.clarification?.exhausted) {
      // Clarification gave up: hand to the dispatcher instead of asking the same question again.
      state.uncertainMessage = noEvidence
        ? `${state.clarification.message} No roadside landmark matched, so no pin is placed.`
        : `${state.clarification.message} Review the candidates below; none is confirmed.`;
      syncUI();
      speakPrompt('Main aapki baat dispatcher ko de raha hoon. Line par bane rahiye.');
      return;
    }

    if (!hasConfidentPin() || noEvidence) {
      state.uncertainMessage = noEvidence
        ? (resolved.insufficientReason || 'Insufficient roadside evidence in this corridor. Please describe another nearby landmark.')
        : 'Candidates are too close to tell apart (top match score below 0.40). Please clarify below or describe another landmark.';

      if (!state.clarification?.needed) {
        state.clarification = {
          needed: true,
          id: 'extra_landmark',
          field: 'extraText',
          question: noEvidence
            ? 'I could not locate a matching roadside landmark. Can you name a petrol pump, school, hospital, or bus stop on the road?'
            : 'Tell me another landmark nearby.',
          options: [],
        };
      }
      syncUI();

      const spokenMsg = state.clarification?.question
        ? `Mujhe pakka nahi pata. ${state.clarification.question}`
        : 'Mujhe pakka nahi pata. Tell me another landmark nearby.';
      speakPrompt(spokenMsg, () => {
        if (fromVoice && voiceAvailable() && state.clarification?.needed) {
          startPhaseListening('clarify');
        }
      });
      return;
    }

    state.uncertainMessage = null;
    state.clarification = null;
    syncUI();

    if (state.clarification?.needed) {
      speakPrompt(state.clarification.question, () => {
        if (fromVoice && voiceAvailable()) {
          startPhaseListening('clarify');
        }
      });
      return;
    }

    if (fromVoice && voiceAvailable()) {
      speakPrompt(confirmPinPrompt(state.candidates[0], state.lang), () => {
        startPhaseListening('confirm');
      });
    }
  }

  async function handleVoiceConfirmFinal(transcript) {
    const decision = classifyYesNo(transcript);
    if (decision === 'yes') {
      // Caller agreement is NOT confirmation: only the dispatcher's button confirms.
      controlsPanel.setVoiceStatus('Caller agreed. Dispatcher: review and confirm the location.', 'warn');
      speakPrompt(line('locationNoted', state.lang));
    } else if (decision === 'no') {
      askAnotherLandmark();
    } else {
      speakPrompt(line('sayYesNo', state.lang), () =>
        startPhaseListening('confirm')
      );
    }
  }

  function speakFirstAidIfUrgent(text, then) {
    const line = state.parsed?.urgent ? firstAidLine(text, state.lang) : null;
    if (line) {
      controlsPanel.setVoiceStatus(`First-aid guidance spoken: "${line}"`, 'warn');
      speakPrompt(line, then);
    } else {
      then?.();
    }
  }

  async function runParseOnly(text, lang, alternatives = []) {
    return apiJson('/api/parse', {
      method: 'POST',
      body: JSON.stringify({ text, lang, alternatives }),
    });
  }

  async function resolveCurrentParsed(fromVoice = false) {
    if (!state.parsed) return;
    const resolved = await apiJson('/api/resolve', {
      method: 'POST',
      body: JSON.stringify({
        lang: state.lang,
        parsed: state.parsed,
        answers: state.answers,
        clarificationHistory: state.clarificationHistory,
        phoneLocation: state.phoneLocation,
        corridorId: state.corridorId,
      }),
    });
    if (resolved) {
      await applyResolutionResult(resolved, fromVoice);
    }
  }

  async function handleVoiceCaptureFinal(transcript, confidence) {
    controlsPanel.setTranscriptText(transcript);
    const quality = evaluateSpeechQuality(transcript, confidence);

    if (!quality.ok) {
      state.voiceRetries += 1;
      if (state.voiceRetries >= 2) {
        controlsPanel.setVoiceStatus(
          'Awaaz saaf nahi aayi — please use the typing box below.',
          'warn'
        );
        speakPrompt('Awaaz saaf nahi aayi, please use the typing box.');
        controlsPanel.focusTypingBox();
        return;
      }

      controlsPanel.setVoiceStatus(
        `Awaaz saaf nahi aayi, dobara boliye. (Retry ${state.voiceRetries}/2)`,
        'warn'
      );
      speakPrompt('Awaaz saaf nahi aayi, dobara boliye.', () => {
        startPhaseListening('capture');
      });
      return;
    }

    state.voiceRetries = 0;
    state.locked = false;
    state.answers = {};
    state.selectedIndex = 0;
    state.uncertainMessage = null;

    const parsed = await runParseOnly(transcript, state.lang, state.alternatives || []);
    if (!parsed) return;
    if (parsed.transcript && parsed.transcript !== transcript) {
      controlsPanel.setTranscriptText(parsed.transcript);
      transcript = parsed.transcript;
    }

    state.parsed = parsed;
    state.transcript = transcript;
    state.readbackText = formatReadback(state.parsed, state.lang);
    controlsPanel.setVoiceStatus('Confirm read-back below (speak Yes/No or click a button).');
    syncUI();

    speakFirstAidIfUrgent(transcript, () =>
      speakPrompt(state.readbackText, () => {
        if (state.readbackText && voiceAvailable()) {
          startPhaseListening('readback');
        }
      })
    );
  }

  async function handleVoiceReadbackFinal(transcript) {
    const decision = classifyYesNo(transcript);
    if (decision === 'yes') {
      await confirmReadback(true);
    } else if (decision === 'no') {
      await rejectReadback(true);
    } else {
      controlsPanel.setVoiceStatus(
        `Heard "${transcript}". Please say Yes/No or click a button.`,
        'warn'
      );
      speakPrompt('Sahi hai? Haan ya nahi boliye.', () => {
        if (state.readbackText && voiceAvailable()) {
          startPhaseListening('readback');
        }
      });
    }
  }

  async function handleVoiceClarifyFinal(transcript) {
    if (!state.clarification) return;
    const answer = matchClarificationSpeech(transcript, state.clarification);
    await answerClarification(state.clarification.id, answer, true);
  }

  async function confirmReadback(fromVoice = false) {
    voice.stopListening();
    state.readbackText = null;
    controlsPanel.setVoiceStatus('');
    await resolveCurrentParsed(fromVoice);
  }

  async function rejectReadback(fromVoice = true) {
    voice.stopListening();
    state.readbackText = null;
    state.candidates = [];
    state.clarification = null;
    state.uncertainMessage = null;
    controlsPanel.setVoiceStatus('Kya galat tha? Speak again or edit the text box.', 'warn');
    syncUI();
    speakPrompt('Kya galat tha?', () => {
      if (fromVoice && voiceAvailable()) {
        startPhaseListening('capture');
      }
    });
  }

  let lastFind = { text: '', at: 0 };
  async function findLocation(text, lang, channel = 'laptop') {
    if (!String(text || '').trim()) {
      const fromLog = [...document.querySelectorAll('#phone-convo-log > div:not([data-old])')]
        .map((d) => d.textContent || '')
        .filter((s) => s.startsWith('Caller:'))
        .map((s) => s.replace(/^Caller:\s*/, '').trim())
        .filter(Boolean)
        .join('. ');
      text = fromLog || (window.__thikanaPhoneLines || []).join('. ');
    }
    if (!String(text || '').trim()) {
      showFriendlyError('Please enter or speak a landmark description first.');
      return;
    }
    // Dictation auto-find and the Find button can fire for the same words: run it once.
    const key = String(text).trim();
    if (key === lastFind.text && Date.now() - lastFind.at < 5000) return;
    lastFind = { text: key, at: Date.now() };
    voice.stopListening();
    // Auto-detect: the agent answers in the language the caller used.
    if (!lang || lang === 'auto') lang = detectCallerLang(text);
    controlsPanel.setDetectedLang(lang, CALL_LANGS.find((l) => l.code === lang)?.label);
    state.lang = lang;
    state.activeCallId = null;
    state.activeCallStatus = null;
    state.locked = false;
    state.answers = {};
    state.clarificationHistory = [];
    state.unconfirmed = [];
    state.callerPlace = null;
    state.supportingReferences = [];
    state.insufficientEvidence = false;
    state.selectedIndex = 0;
    state.readbackText = null;
    state.uncertainMessage = null;
    // A new description picks its own road (GPS, road name or named place). The map's
    // current corridor is only a view and must not force the search onto that road.
    state.corridorId = null;
    controlsPanel.setVoiceStatus('Finding location…', 'listening');

    const parsed = await runParseOnly(text, lang);
    controlsPanel.setVoiceStatus('');
    if (!parsed) return;
    state.parsed = parsed;
    state.transcript = text;
    state.candidates = [];
    state.clarification = null;
    state.callerConfirmed = false;
    // Conversation: ask only what is needed, then read the location back, then show pins.
    if (window.__thikanaPhoneConfirmed) {
      // The phone flow already asked its questions and the caller said yes: no second round.
      window.__thikanaPhoneConfirmed = false;
      state.convo = null;
      state.pinsHidden = false;
      state.callerConfirmed = true;
    } else {
      state.convo = { channel, stage: null, lang: channel === 'phone' ? lang || 'en-IN' : state.lang };
      state.pinsHidden = true;
    }
    convoLog('caller', text);
    await resolveCurrentParsed(false);
  }

  /* ---------------- Conversation (Wispr Flow on the laptop, or the phone mic) ----------------
   * description → questions only if Thikana needs them → one final read-back → Yes → pins.
   * Questions are spoken on the laptop (Flow) or on the phone (phone mic); every line is
   * also shown in the conversation log here. The dispatcher still confirms the pin.
   */
  function convoLog(who, text) {
    state.convoLog = [...(state.convoLog || []), { who, text }].slice(-12);
    renderConvoLog();
  }

  function renderConvoLog() {
    root.querySelector('#convo-log')?.remove();
    return;
    const host = root.querySelector('#result-panel');
    if (!host) return;
    let el = host.querySelector('#convo-log');
    if (!state.convoLog?.length) { el?.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'convo-log';
      el.className = 'convo-log';
      const note = host.querySelector('#route-note');
      if (note) note.after(el); else host.prepend(el);
    }
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    // Caller lines: key words coloured (where the caller is, where the incident is, direction,
    // side / before-after), and a new line appears word by word, as if heard live.
    const rx = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const marks = [];
    if (state.callerPlace?.query) marks.push([rx(state.callerPlace.query), 'hl-caller']);
    if (state.placeQuery) marks.push([rx(state.placeQuery), 'hl-incident']);
    marks.push(['towards?\\s+\\p{L}+(?:\\s+(?:side|road|junction))?|\\p{L}+\\s+(?:side|vaipu|taraf|kade|pakkam)', 'hl-dir']);
    marks.push(['opposite side|other side|same side|my side|just before|just after|before|after|opposite|avatali|saamne|mundu|tarvata|taruvata|pehle|baad', 'hl-rel']);
    const legend = '<div class="convo-legend"><span class="hl-caller">caller is at</span><span class="hl-incident">incident</span><span class="hl-dir">direction</span><span class="hl-rel">side / before-after</span></div>';
    const paint = (text) => {
      let html = esc(text);
      for (const [pat, cls] of marks) {
        try { html = html.replace(new RegExp(`(?<![\\p{L}>])(${pat})(?![\\p{L}])`, 'giu'), `<mark class="${cls}">$1</mark>`); } catch (_e) { /* bad pattern */ }
      }
      return html;
    };
    const wordByWord = (html) => {
      let i = 0;
      return html.replace(/(<mark[^>]*>.*?<\/mark>|[^\s<]+)/g, (w) => `<span class="ww" style="animation-delay:${(i++) * 90}ms">${w}</span>`);
    };
    el.innerHTML = `<div class="convo-title">Conversation${state.convo?.channel === 'phone' ? ' · on phone' : ''}</div>${state.convoLog
      .map((l) => {
        if (l.who !== 'caller') return `<div class="convo-line convo-${l.who}"><b>Thikana:</b> ${esc(l.text)}</div>`;
        const body = l.shown ? paint(l.text) : wordByWord(paint(l.text));
        l.shown = true;
        return `<div class="convo-line convo-caller"><b>Caller:</b> ${body}</div>`;
      }).join('')}${state.convoLog.some((l) => l.who === 'caller') ? legend : ''}`;
    el.scrollTop = el.scrollHeight;
  }

  function convoSay(text, kind = 'info', options = [], channel = state.convo?.channel, lang = state.convo?.lang) {
    return;
    if (!text) return;
    convoLog('thikana', text);
    controlsPanel.setVoiceStatus(`Thikana: ${text}`, kind === 'done' ? '' : 'listening');
    if (channel === 'phone' && phoneMicCode()) {
      sayOnPhone(text, { kind, options, lang: lang || 'en-IN' });
    } else {
      speakPrompt(text);
    }
  }

  function endConvo() {
    state.convo = null;
    state.pinsHidden = false;
    state.readbackText = null;
    controlsPanel.setAnswerMode(false);
  }

  /** After each resolution: ask the next question, or read the location back. */
  function convoNext() {
    const noEvidence = state.insufficientEvidence;
    // Questions used up but there is a best match: read it back instead of giving up.
    if (state.clarification?.exhausted && !noEvidence && state.candidates.length) {
      state.clarification = null;
      state.convo.stage = 'final';
      state.uncertainMessage = 'Best match after the questions; check it carefully before confirming.';
      state.readbackText = finalReadback(state.candidates[0]);
      state.pinsHidden = true;
      syncUI();
      controlsPanel.setAnswerMode(true, 'Yes or No');
      convoSay(state.readbackText, 'yesno');
      return;
    }
    if (state.clarification?.exhausted) {
      state.uncertainMessage = `${state.clarification.message} Review the candidates; none is confirmed.`;
      const { channel, lang } = state.convo;
      endConvo();
      syncUI();
      convoSay('Thank you. A dispatcher will take over now. Please stay on the line.', 'done', [], channel, lang);
      return;
    }
    if (!hasConfidentPin() || noEvidence || state.clarification?.needed) {
      if (!state.clarification?.needed) {
        state.clarification = {
          needed: true,
          id: 'extra_landmark',
          field: 'extraText',
          question: noEvidence
            ? 'I could not find that place on the road. Can you name a petrol pump, school, hospital or bus stop nearby?'
            : 'Tell me one more landmark near you.',
          options: ["I don't know"],
        };
      }
      state.uncertainMessage = null;
      state.convo.stage = 'clarify';
      state.pinsHidden = true;
      syncUI();
      const q = state.clarification.question;
      controlsPanel.setAnswerMode(true, q);
      convoSay(q, 'question', state.clarification.options || []);
      return;
    }
    // Enough to place it: one final read-back, pins stay hidden until the caller says yes.
    state.convo.stage = 'final';
    state.clarification = null;
    state.uncertainMessage = null;
    state.readbackText = finalReadback(state.candidates[0]);
    state.pinsHidden = true;
    syncUI();
    controlsPanel.setAnswerMode(true, 'Yes or No');
    convoSay(state.readbackText, 'yesno');
  }

  /** Drop bare "no / nothing / ledu" answers to the extra-landmark question. */
  function cleanExtra(t) {
    const parts = String(t || '').split(/,\s*/).map((s) => s.trim())
      .filter((s) => s && !/^(no|nope|nothing|none|no landmark|not really|ledu|ledhu|emi ledu|nahi|nahin|kuch nahi|illa|illai|no sir|no madam)\.?$/i.test(s));
    return parts.length ? parts.join(', ') : null;
  }

  /** "You are near Wipro Gate. The accident is … just before SBI Toll Plaza, towards Bengaluru. Is that correct?" */
  function finalReadback(top) {
    if (!top) return 'I could not place it yet. Is that correct?';
    const text = state.transcript || '';
    const opposite = /\bopposite\s+side\b|avatali|doosri taraf|ಆಚೆ|எதிர்/i.test(text) || Boolean(top.oppositeSide) || state.answers?.roadSide === 'opposite';
    const unconfirmed = state.unconfirmed || [];
    if (top.anchorOffset) {
      const said = (String(text).match(/\btowards?\s+(\p{L}+)/iu) || [])[1];
      const towards = said ? `${said[0].toUpperCase()}${said.slice(1)}` : String(top.directionLabel || '').replace(/\s+side$/i, '');
      return buildReadback({
        anchor: { rel: top.anchorOffset.relation, name: top.anchorOffset.anchorName, near: top.callerNear || null },
        opposite: Boolean(top.oppositeSide), towards, unconfirmed,
      }, state.lang);
    }
    const direction = state.parsed?.direction && state.parsed.direction !== 'highway' ? state.parsed.direction : null;
    // Read back the caller's own words ("the Electronic City Toll Gate"), not the raw map label
    // ("Elevated Section/ Electronic City"), when the pin is a named place matched from them.
    const spoken = top.relevanceClass === 'geocoded' && state.placeQuery ? state.placeQuery : String(top.name).replace(/^just (before|after) /, '');
    const the = state.lang === 'en-IN' && !/^(the|a)\s/i.test(spoken) && /\b(gate|plaza|junction|toll|bus stop|signal|flyover)\b/i.test(spoken) ? 'the ' : '';
    let you = null;
    if (state.callerPlace?.name) you = { kind: 'at', name: state.callerPlace.name };
    else if (state.answers?.samePlace === 'same') you = { kind: 'same' };
    else if (state.answers?.samePlace === 'elsewhere') you = { kind: 'elsewhere' };
    return buildReadback({
      you, place: `${the}${spoken}`, road: top.roadName || state.dataset?.road?.name || null,
      opposite, towards: direction ? direction.replace(/\s+side$/i, '') : null,
      relation: top.relationApplied || (['before', 'after'].includes(state.answers?.relation) ? state.answers.relation : null),
      extra: cleanExtra(state.answers?.extraText), unconfirmed,
    }, state.lang);
  }

  /** " Not confirmed: direction of travel." — said in the read-back, never guessed. */
  function unconfirmedLine() {
    const list = state.unconfirmed || [];
    return list.length ? ` Not confirmed: ${list.join(', ')}.` : '';
  }

  /** An answer from Flow / typing (answer mode), the phone, or the Yes/No buttons. */
  async function convoAnswer(text) {
    if (!state.convo) return;
    const answer = String(text || '').trim();
    if (!answer) return;
    convoLog('caller', answer);
    const stage = state.convo.stage;
    if (stage === 'restart') {
      const { channel, lang } = state.convo;
      controlsPanel.setAnswerMode(false);
      controlsPanel.setTranscriptText(answer);
      await findLocation(answer, lang, channel);
      return;
    }
    if (stage === 'clarify' && state.clarification) {
      const c = state.clarification;
      const value = matchClarificationSpeech(answer, c);
      const opts = c.options || [];
      if (opts.length && !opts.includes(value) && !['nearby_landmark', 'more_landmark', 'extra_landmark'].includes(c.id) && !(c.id === 'incident_relation' && value)) {
        convoSay(`Sorry, please say one of: ${opts.join(', ')}.`, 'question', opts);
        return;
      }
      await answerClarification(c.id, value, false);
      return;
    }
    if (stage === 'final') {
      const yn = classifyYesNo(answer);
      if (yn === 'yes') {
        const { channel, lang } = state.convo;
        state.callerConfirmed = true; // the caller agreed with the read-back: show the pins
        endConvo();
        syncUI();
        convoSay(scriptLine('arranging', lang), 'done', [], channel, lang);
        controlsPanel.setVoiceStatus('Caller confirmed the location. Dispatcher: check and confirm the pin.', 'warn');
      } else if (yn === 'no') {
        state.convo.stage = 'restart';
        state.readbackText = null;
        state.candidates = [];
        syncUI();
        controlsPanel.setAnswerMode(true, 'Describe the place again');
        convoSay('Okay. Please tell me again where it is.', 'question');
      } else if (answer.split(/\s+/).length >= 3) {
        // Not yes/no but more detail ("no, it's after the toll"): add it and locate again.
        const { channel, lang } = state.convo;
        const combined = `${state.transcript || ''}. ${answer}`;
        controlsPanel.setAnswerMode(false);
        controlsPanel.setTranscriptText(combined);
        await findLocation(combined, lang, channel);
      } else {
        convoSay('Please say yes or no. Is that correct?', 'yesno');
      }
    }
  }

  async function answerClarification(questionId, answer, fromVoice = false) {
    if (!state.parsed) return;
    voice.stopListening();
    state.locked = false;
    state.selectedIndex = 0;

    const clarified = await apiJson('/api/clarify', {
      method: 'POST',
      body: JSON.stringify({
        lang: state.lang,
        parsed: state.parsed,
        answers: state.answers,
        clarificationHistory: state.clarificationHistory,
        questionId,
        answer,
        phoneLocation: state.phoneLocation,
        corridorId: state.corridorId,
      }),
    });
    if (!clarified) return;

    state.answers = clarified.answers || state.answers;
    state.clarificationHistory = clarified.clarificationHistory || state.clarificationHistory;
    await applyResolutionResult(clarified, fromVoice);
  }

  function selectCandidate(index) {
    if (!state.candidates.length || state.insufficientEvidence) return;
    if (index < 0 || index >= state.candidates.length) return;
    state.selectedIndex = index;
    syncUI();
  }

  async function confirmPin() {
    if (!hasConfidentPin() && !state.candidates.length) return;
    const activeCand = state.candidates[state.selectedIndex] || state.candidates[0];
    if (!activeCand) return;

    if (state.activeCallId && state.activeCallStatus === 'pending_dispatcher') {
      const confirmedRes = await apiJson(
        `/telephony/dispatcher-confirm/${encodeURIComponent(state.activeCallId)}`,
        {
          method: 'POST',
          body: JSON.stringify({ candidateId: activeCand.id }),
        }
      );
      if (!confirmedRes) return;
      state.activeCallStatus = 'dispatcher_confirmed';
    }

    voice.stopListening();
    state.locked = true;
    bottomBar.stopTimer();
    syncUI();
    const directionsText = buildDriverDirections({
      parsed: state.parsed,
      candidate: activeCand,
      road: state.dataset?.road,
    });
    // dispatcherConfirmedLine: "Location confirmed by dispatcher. Pin locked."
    // Does NOT claim that an ambulance has been dispatched.
    speakPrompt(`${dispatcherConfirmedLine(state.lang)} ${directionsText}`);
  }

  function askAnotherLandmark() {
    voice.stopListening();
    state.locked = false;
    state.uncertainMessage = null;
    state.clarification = {
      needed: true,
      id: 'extra_landmark',
      field: 'extraText',
      question: line('another', state.lang),
      options: [],
    };
    syncUI();
    speakPrompt(state.clarification.question, () => {
      if (voiceAvailable()) startPhaseListening('clarify');
    });
  }

  mapView = mountMapView(root.querySelector('#map-panel'), {
    onSelectCandidate: selectCandidate,
    onPhoneLocationChange: async (loc) => {
      state.phoneLocation = loc;
      if (state.parsed && !state.readbackText) {
        await resolveCurrentParsed(false);
      }
    },
  });

  controlsPanel = mountControlsPanel(root.querySelector('#controls-panel'), {
    resultsContainer: root.querySelector('#result-panel'),
    speechSupported,
    serverStt,
    onEngineChange: (engine) => {
      state.engine = engine;
    },
    onLangChange: (lang) => {
      state.lang = lang === 'auto' ? state.lang || 'en-IN' : lang;
    },
    onFirstInput: () => { if (!state.callStartedAt) state.callStartedAt = Date.now(); bottomBar.startTimer(); },
    onToggleMic: (lang) => {
      // Laptop mic needs a language for the browser recogniser; auto → English (code-mixed is fine).
      state.lang = lang === 'auto' ? 'en-IN' : lang;
      bottomBar.startTimer();
      if (state.listening) {
        // "Tap to stop" means "done speaking": keep and process what was said.
        voice.finishListening();
        state.listening = false;
        controlsPanel.setListeningState(false);
        controlsPanel.setVoiceStatus('');
        return;
      }
      state.voiceRetries = 0;
      controlsPanel.setVoiceStatus('Call started — greeting caller…', 'listening');
      speakPrompt(GREETING[state.lang] || GREETING['hi-IN'], () => {
        controlsPanel.setVoiceStatus('Listening for caller landmarks...', 'listening');
        startPhaseListening('capture');
      });
    },
    onReadbackConfirm: () => (state.convo?.stage === 'final' ? convoAnswer('yes') : confirmReadback(false)),
    onReadbackReject: () => (state.convo?.stage === 'final' ? convoAnswer('no') : rejectReadback(voiceAvailable())),
    onTextAnswer: (text) => convoAnswer(text),
    onFindLocation: findLocation,
    onAnswerClarification: (id, ans) => {
      if (state.convo) convoLog('caller', ans);
      return answerClarification(id, ans, false);
    },
    onSelectCandidate: selectCandidate,
    onClear: () => {
      endConvo();
      state.callerConfirmed = false;
      state.convoLog = [];
      renderConvoLog();
      voice.stopListening();
      voice.stopSpeaking();
      showFriendlyError('');
      state.listening = false;
      state.voicePhase = 'idle';
      state.voiceRetries = 0;
      state.activeCallId = null;
      state.activeCallStatus = null;
      state.parsed = null;
      state.answers = {};
      state.clarificationHistory = [];
      state.candidates = [];
      state.supportingReferences = [];
      state.insufficientEvidence = false;
      state.clarification = null;
      state.readbackText = null;
      state.uncertainMessage = null;
      state.selectedIndex = 0;
      state.locked = false;
      state.currentJobId = null;
      controlsPanel.setListeningState(false);
      controlsPanel.setVoiceStatus('');
      bottomBar.resetTimer();
      syncUI();
    },
  });

  async function bottomBarAssign(unitId) {
    const activeCand = state.candidates[state.selectedIndex] || state.candidates[0];
    if (!state.locked || !activeCand) return { error: 'Confirm a location first.' };
    const directions = buildDriverDirections({ parsed: state.parsed, candidate: activeCand, road: state.dataset?.road }) + (roadDetail() ? ` Road detail: ${roadDetail()}.` : '');
    try {
      const res = await fetch('/api/dispatch/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unitId,
          // Phone calls: the server uses its own confirmed record for this call.
          callId: state.activeCallStatus === 'dispatcher_confirmed' ? state.activeCallId : null,
          destination: activeCand.osmName ? { ...activeCand, label: activeCand.name } : activeCand,
          directions,
          urgent: Boolean(state.parsed?.urgent),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { error: body.error || `Assignment failed (HTTP ${res.status}).` };
      state.currentJobId = body.job.id;
      callClock.stop();
      bottomBar.setJob(body.job);
      ambulancePanel?.setAssigned(unitId);
      refreshDispatch();
      return {};
    } catch (_e) {
      return { error: 'Could not reach the server.' };
    }
  }

  bottomBar = mountBottomBar(root.querySelector('#bottom-bar-mount'), {
    onAssign: (unitId) => bottomBarAssign(unitId),
    onSimulateDrive: async (jobId) => {
      await fetch(`/api/dispatch/jobs/${encodeURIComponent(jobId)}/simulate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 45 }),
      }).catch(() => {});
    },
    onCancelJob: async (jobId) => {
      await fetch(`/api/dispatch/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(() => {});
      state.currentJobId = null;
      recoKey = null; // re-rank: the cancelled unit is free again
      refreshDispatch();
      syncUI();
    },
    onConfirm: () => confirmPin(),
    onNotRight: () => askAnotherLandmark(),
    onSavePinName: async (name) => {
      const activeCand = state.candidates[state.selectedIndex] || state.candidates[0];
      if (!activeCand) return false;
      const savedRes = await apiJson('/api/custom-landmarks', {
        method: 'POST',
        body: JSON.stringify({
          name,
          lat: activeCand.lat,
          lon: activeCand.lon,
        }),
      });
      if (!savedRes?.customLandmarks) return false;

      if (state.dataset) {
        state.dataset.customLandmarks = savedRes.customLandmarks;
      }
      mapView.renderCustomLandmarks(savedRes.customLandmarks);
      statusPanel.updateCustomPinCount(savedRes.customLandmarks.length);
      return true;
    },
  });

  ambulancePanel = mountAmbulancePanel(bottomBar.recoEl, {
    onAssign: (unitId) => bottomBarAssign(unitId),
    onFocus: (c) => { if (c) mapView.setRecommendation(c, recoIncident); },
  });

  /* ---------------- Dispatcher voice commands (Wispr Flow) ---------------- */
  const cmdInput = root.querySelector('#cmd-input');
  const cmdOut = root.querySelector('#cmd-out');
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const say = (html, kind = 'ok') => { cmdOut.className = `cmd-out is-${kind}`; cmdOut.innerHTML = html; };
  const pinNow = () => state.candidates[state.selectedIndex] || state.candidates[0] || null;

  /** Moves the pin along the road towards one of its ends ("200 m towards Silk Board"). */
  function movePin(meters, towards) {
    const cand = pinNow();
    const road = state.dataset?.road;
    if (!cand || !road?.points?.length) return 'No pin or road to move along.';
    const words = towards.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const hits = (label) => words.some((w) => String(label || '').toLowerCase().includes(w));
    const toB = hits(road.endB) ? true : hits(road.endA) ? false : null;
    if (toB == null) return `“${towards}” is not an end of ${road.name || 'this road'} (${road.endA} / ${road.endB}).`;
    const pts = road.points;
    const R = 6371000; const rad = (d) => (d * Math.PI) / 180;
    const dist = (a, b) => 2 * R * Math.asin(Math.sqrt(Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2));
    let i = 0; let best = Infinity;
    pts.forEach((p, k) => { const d = dist(p, [cand.lat, cand.lon]); if (d < best) { best = d; i = k; } });
    if (best > 5000) return 'The pin is too far from this road to use its direction.';
    // Direction of the road near the pin, towards the chosen end; the pin moves that way.
    const j = Math.max(0, Math.min(pts.length - 1, i + (toB ? 5 : -5)));
    const from = pts[toB ? Math.min(i, j) : Math.max(i, j)];
    const to = pts[toB ? Math.max(i, j) : Math.min(i, j)];
    const dy = (to[0] - from[0]) * 111320;
    const dx = (to[1] - from[1]) * 111320 * Math.cos(rad(cand.lat));
    const n = Math.hypot(dx, dy);
    if (!n) return 'Could not tell the road direction here.';
    const pos = [cand.lat + ((dy / n) * meters) / 111320, cand.lon + ((dx / n) * meters) / (111320 * Math.cos(rad(cand.lat)))];
    const moved = { ...cand, lat: +pos[0].toFixed(6), lon: +pos[1].toFixed(6), nudged: true, osmName: cand.osmName || cand.name, name: `${meters} m towards ${(toB ? road.endB : road.endA).replace(/\s+side$/i, '')} from ${cand.name}` };
    state.candidates = state.candidates.map((c) => (c === cand ? moved : c));
    recoKey = null;
    syncUI();
    mapView.focus?.(moved.lat, moved.lon);
    return null;
  }

  async function runCommand(text) {
    const cmds = parseCommands(text);
    if (!cmds.length) return;
    const done = [];
    for (const c of cmds) {
      if (c.type === 'confirm') {
        const btn = root.querySelector('#confirm-location-btn');
        if (state.locked) { done.push('✓ already confirmed'); continue; }
        if (!btn || btn.disabled) { say('No location to confirm yet.', 'warn'); return; }
        btn.click(); done.push('✓ location confirmed'); await wait(600);
      } else if (c.type === 'notRight') {
        root.querySelector('#not-right-btn')?.click(); done.push('✓ asking the caller for another landmark');
      } else if (c.type === 'assign') {
        if (!state.locked) { say('Confirm the location first, then assign.', 'warn'); return; }
        for (let k = 0; k < 20 && !lastReco; k += 1) await wait(300);
        const list = lastReco?.candidates || [];
        const unit = c.unit
          ? list.find((u) => new RegExp(`\\b${c.unit}$`, 'i').test(u.label) || u.id.toUpperCase().endsWith(c.unit))
          : list.find((u) => u.id === lastReco?.recommended);
        if (!unit) { say(c.unit ? `Ambulance ${c.unit} is not available for this call.` : 'No ambulance available.', 'warn'); return; }
        const r = await bottomBarAssign(unit.id);
        if (r?.error) { say(r.error, 'warn'); return; }
        done.push(`✓ ${unit.label} assigned`);
      } else if (c.type === 'movePin') {
        const err = movePin(c.meters, c.towards);
        if (err) { say(err, 'warn'); return; }
        done.push(`✓ pin moved ${c.meters} m towards ${c.towards}`);
      } else if (c.type === 'zoom') {
        const p = pinNow(); if (p) mapView.focus?.(p.lat, p.lon); done.push('✓ zoomed to the pin');
      } else if (c.type === 'cancelJob') {
        const b = root.querySelector('#cancel-job-btn');
        if (b && !b.hidden) { b.click(); done.push('✓ job cancelled'); } else { say('No active job to cancel.', 'warn'); return; }
      } else if (c.type === 'newCall') {
        root.querySelector('#clear-transcript-btn')?.click(); done.push('✓ ready for a new call');
      } else if (c.type === 'find') {
        root.querySelector('#find-location-btn')?.click(); done.push('✓ finding the location');
      } else {
        say(`Didn't understand “${c.text}”. Try: confirm location · assign ambulance A · move pin 200 m towards Silk Board · new call`, 'warn');
        return;
      }
    }
    say(done.join(' · '));
  }
  root.querySelector('#cmd-bar').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = cmdInput.value.trim();
    if (!text) return;
    cmdInput.value = '';
    say(`“${text.replace(/[<>&]/g, '')}”…`, 'busy');
    await runCommand(text);
  });
  // Wispr Flow types the words and usually no Enter: run the command once the text settles.
  let cmdTimer = null;
  cmdInput.addEventListener('input', () => {
    clearTimeout(cmdTimer);
    cmdTimer = setTimeout(() => { if (cmdInput.value.trim().split(/\s+/).length >= 2) root.querySelector('#cmd-bar').requestSubmit(); }, 1200);
  });
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); cmdInput.focus(); }
  });

  const themeSel = root.querySelector('#theme-select');
  const applyTheme = (t) => { document.documentElement.dataset.theme = t; localStorage.setItem('thikana.theme', t); };
  themeSel.value = localStorage.getItem('thikana.theme') || 'navy';
  applyTheme(themeSel.value);
  themeSel.addEventListener('change', () => applyTheme(themeSel.value));
  themeSel.addEventListener('click', (e) => e.stopPropagation());
  root.querySelector('#loc-panel').addEventListener('click', (e) => {
    const { lat, lon } = e.currentTarget.dataset;
    if (lat && lon) mapView.focus?.(Number(lat), Number(lon));
  });
  root.querySelector('#flow-steps').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-target]');
    if (!b) return;
    const el = root.querySelector(`#${b.dataset.target}`);
    el?.classList.remove('is-folded');
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  // A folded panel opens again when its header is clicked.
  for (const id of ['controls-panel', 'result-panel']) {
    root.querySelector(`#${id}`).addEventListener('click', (e) => {
      const panel = e.currentTarget;
      if (panel.classList.contains('is-folded') && e.target.closest('.panel-head')) panel.classList.remove('is-folded');
    });
  }
  root.querySelector('.more-pop')?.addEventListener('click', (e) => {
    if (e.target.closest('.more-item')) root.querySelector('.more-menu').open = false;
  });
  root.querySelector('#logout-btn')?.addEventListener('click', logout);
  root.querySelector('#caller-qr-btn')?.addEventListener('click', openCallerQr);
  // Phone mic: the phone's words land in the transcript box, then the location is found.
  const phoneHandlers = {
    realtime,
    onInterim: (t) => {
      speaking('caller', 1200);
      if (state.convo && state.convo.stage !== 'restart') {
        controlsPanel.setVoiceStatus(`Phone (answering): "${t}"`, 'listening');
        return;
      }
      controlsPanel.setTranscriptText(t);
      controlsPanel.setVoiceStatus(`Phone: "${t}"`, 'listening');
    },
    onFinal: (t, lang) => {
      document.querySelector('.qr-overlay')?.remove();
      const appendConvo = (role, msg) => {
        let log = document.querySelector('#phone-convo-log');
        if (!log) {
          const host = document.querySelector('#live-call') || document.querySelector('#controls-panel') || document.body;
          document.querySelector('#lc-chat')?.remove();
          log = document.createElement('div');
          log.id = 'phone-convo-log';
          log.className = 'lc-chat';
          host.appendChild(log);
          // Ask the caller: the dispatcher speaks (Wispr Flow) in English; Thikana asks in the caller's language.
          const ask = document.createElement('form');
          ask.id = 'ask-caller';
          ask.className = 'ask-caller';
          ask.innerHTML = '<input id="ask-caller-input" autocomplete="off" placeholder="🎙 Ask the caller… (speak with Wispr Flow, in English)"><button type="submit">Ask</button>';
          host.appendChild(ask);
          ask.addEventListener('submit', async (ev) => {
            ev.preventDefault();
            const inp = ask.querySelector('input');
            const q = inp.value.trim();
            const code = phoneMicCode();
            if (!q || !code) return;
            inp.value = '';
            inp.placeholder = 'Translating…';
            const r = await fetch('/api/ask-caller', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, text: q, lang: window.__thikanaCallerLang || 'en-IN' }) })
              .then((x) => (x.ok ? x.json() : null)).catch(() => null);
            inp.placeholder = '🎙 Ask the caller… (speak with Wispr Flow, in English)';
            if (!r) { appendConvo('Dispatcher', `${q} (not sent: phone not connected)`); return; }
            appendConvo('Dispatcher', q);
          });
        }
        const row = document.createElement('div');
        const kind = role === 'Thikana' ? 'thikana' : role === 'Dispatcher' ? 'dispatcher' : role.startsWith('Caller (') ? 'caller-en' : 'caller';
        row.className = `bubble b-${kind}`;
        // textContent of the row stays "Role: text": the auto-find reads Caller lines that way.
        row.innerHTML = `<b>${role}:</b> <span></span>`;
        row.querySelector('span').textContent = String(msg);
        log.appendChild(row);
        speaking(kind === 'thikana' ? 'thikana' : kind === 'dispatcher' ? 'dispatcher' : kind === 'caller' ? 'caller' : null, kind === 'thikana' ? Math.min(9000, 900 + String(msg).length * 55) : 1500);
        if (kind === 'caller') callClock.start();
        log.scrollTop = log.scrollHeight;
      };
      if (String(t || '').startsWith('__ASKANS__:')) {
        // The caller's answer to the dispatcher's own question, in English.
        const said = t.slice(11);
        fetch('/api/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: said, to: 'en-IN' }) })
          .then((x) => (x.ok ? x.json() : null)).catch(() => null)
          .then((r) => appendConvo('Caller (in English)', r?.text || said));
        return;
      }
      if (!String(t || '').startsWith('__') && lang) window.__thikanaCallerLang = lang;
      if (t === '__FIX__') {
        // Caller said the read-back was wrong: keep only the injury line (the 2nd), drop every line that named the old place.
        const rows = [...document.querySelectorAll('#phone-convo-log > div')].filter((d) => (d.textContent || '').startsWith('Caller:'));
        let kept = 0;
        for (const r of rows) {
          const said = (r.textContent || '').replace(/^Caller:\s*/, '');
          if (kept < 2 && !/^\s*(hello|hi|hey|namaste|namaskaram|vanakkam|namaskara|హలో|హాయ్|నమస్కారం|నమస్తే|हेलो|हाय|नमस्ते)\s*[.!?]*\s*$/i.test(said)) { kept += 1; if (kept === 2) continue; }
          r.dataset.old = '1';
          r.style.opacity = '0.45';
          r.title = 'Corrected by the caller: not used for the location';
        }
        return;
      }
      if (String(t || '').startsWith('__EXTRAS__:')) {
        try { window.__thikanaRoadExtras = JSON.parse(t.slice(11)); } catch (_e) { /* ignore */ }
        return;
      }
      if (String(t || '').startsWith('__AI__:')) {
        const aiText = t.slice(7);
        controlsPanel.setVoiceStatus(`Thikana: ${aiText}`, 'asking');
        appendConvo('Thikana', aiText);
        if (/arrange help immediately|వెంటనే సహాయం|तुरंत मदद|ತಕ್ಷಣ ಸಹಾಯ|உடனடியாக உதவி/i.test(aiText)) {
          setTimeout(() => {
            const fromLog = [...document.querySelectorAll('#phone-convo-log > div:not([data-old])')]
              .map((d) => d.textContent || '')
              .filter((s) => s.startsWith('Caller:'))
              .map((s) => s.replace(/^Caller:\s*/, '').trim())
              .filter(Boolean)
              .join('. ');
            const fullText = fromLog || (window.__thikanaPhoneLines || []).join('. ');
            if (fullText) controlsPanel.setTranscriptText(fullText);
            window.__thikanaPhoneConfirmed = true; // caller already confirmed on the phone: show the pin
            const btn = document.querySelector('#find-location-btn') || document.querySelector('#locate-btn') || document.querySelector('button.btn-primary');
            btn?.click();
          }, 10000);
        }
        return;
      }
      controlsPanel.setTranscriptText(t);
      appendConvo('Caller', t);
      // A phone-mic call is live from its first word ("hello"): count it and open the calls column.
      if (!window.__thikanaPhoneLive) { window.__thikanaPhoneLive = true; refreshDispatch(); }
      if (/^\s*(hello|hi|hey|namaste|namaskaram|vanakkam|namaskara|హలో|హాయ్|నమస్కారం|నమస్తే|हेलो|हाय|नमस्ते)\s*[.!?]*\s*$/i.test(t)) return;
      window.__thikanaPhoneLines = window.__thikanaPhoneLines || [];
      window.__thikanaPhoneLines.push(t);
      controlsPanel.setTranscriptText(window.__thikanaPhoneLines.join('. '));
      bottomBar.startTimer();
    },
  };
  // A bookmarked phone link works straight away: the console pairs on load with the same code.
  autoPairPhoneMic(phoneHandlers);
  root.querySelector('#phone-mic-btn')?.addEventListener('click', () => openPhoneMicPairing(phoneHandlers));
  root.querySelector('#demo-btn')?.addEventListener('click', openDemoMenu);

  mountLiveCallsPanel(root.querySelector('#live-calls-panel'), {
    realtime,
    onLoadCall: (call, selectedCandidateId) => {
      voice.stopListening();
      state.activeCallId = call.id;
      state.activeCallStatus = call.status;
      state.lang = call.lang;
      if (call.phoneLocation) state.phoneLocation = call.phoneLocation;
      state.parsed = call.parsed;
      state.answers = call.answers || {};
      state.clarificationHistory = call.clarificationHistory || [];
      state.candidates = call.candidates || [];
      state.supportingReferences = call.supportingReferences || [];
      state.insufficientEvidence = Boolean(call.insufficientEvidence);
      state.clarification = call.clarification || null;
      state.readbackText = null;
      state.uncertainMessage = call.insufficientEvidence
        ? (call.insufficientReason || 'Insufficient roadside evidence for this call.')
        : null;

      if (call.status === 'dispatcher_confirmed' && call.confirmed) {
        const idx = state.candidates.findIndex((c) => c.id === call.confirmed.id);
        if (idx >= 0) {
          state.selectedIndex = idx;
        } else {
          state.candidates = [call.confirmed, ...state.candidates];
          state.selectedIndex = 0;
        }
        state.locked = true;
      } else {
        const pickedIdx = selectedCandidateId
          ? state.candidates.findIndex((c) => c.id === selectedCandidateId)
          : -1;
        state.selectedIndex = pickedIdx >= 0 ? pickedIdx : 0;
        state.locked = false;
      }

      state.currentJobId = null;
      fetch('/api/dispatch/jobs').then((r) => r.json()).then(({ jobs = [] }) => {
        const j = jobs.find((x) => x.callId === call.id && x.status !== 'cancelled');
        state.currentJobId = j?.id || null;
        bottomBar.setJob(j || null);
      }).catch(() => {});
      controlsPanel.setTranscriptText(call.transcript.map((t) => t.text).join(' / '));
      bottomBar.startTimer();
      if (state.locked) {
        bottomBar.stopTimer();
        // Phone call: measure from when the call started, not when the dispatcher opened it.
        if (call.startedAt && call.confirmedAt) bottomBar.setConfirmedAfter(call.confirmedAt - call.startedAt);
      }
      syncUI();
    },
    onCallConfirmed: (call) => {
      if (state.activeCallId === call.id || (call.confirmed && !state.parsed)) {
        state.activeCallId = call.id;
        state.activeCallStatus = 'dispatcher_confirmed';
        if (call.candidates?.length) state.candidates = call.candidates;
        if (call.confirmed) {
          const idx = state.candidates.findIndex((c) => c.id === call.confirmed.id);
          if (idx >= 0) state.selectedIndex = idx;
          else {
            state.candidates = [call.confirmed, ...state.candidates];
            state.selectedIndex = 0;
          }
        }
        state.locked = true;
        bottomBar.stopTimer();
        if (call.startedAt && call.confirmedAt) bottomBar.setConfirmedAfter(call.confirmedAt - call.startedAt);
        syncUI();
      }
    },
  });

  statusPanel = mountStatusPanel(root.querySelector('#status-panel'));
  const statusResult = await statusPanel.refresh();

  if (statusResult.error) {
    showFriendlyError(statusResult.error);
  }

  const sys = statusResult.health || {};
  const sysPill = root.querySelector('#sys-pill');
  const lmCount = statusResult.data?.landmarks?.length;
  root.querySelector('#sys-pill-text').textContent = statusResult.error
    ? 'Server unreachable'
    : `${sys.data === 'osm' ? 'OSM data' : 'Sample data'}${lmCount ? ` · ${lmCount} landmarks` : ''} · ${sys.parser === 'llm' ? 'LLM parser' : 'offline parser'}`;
  sysPill.classList.toggle('is-warn', Boolean(statusResult.error) || sys.data !== 'osm');
  if (sys.data && sys.data !== 'osm') {
    noteBannerEl.hidden = false;
    noteBannerEl.textContent = 'Running on synthetic sample data, not real geography. Candidates are for demonstration only.';
  }

  // Ambulance units + current job status (simulated dispatch).
  // Calls column: click the strip to open it by hand (stays open until reload).
  let callsPinnedOpen = false;
  function setCallsCollapsed(on) {
    const grid = root.querySelector('.console-grid');
    if (grid.classList.contains('calls-collapsed') === on) return;
    grid.classList.toggle('calls-collapsed', on);
    // The map's box changed: let Leaflet re-measure after the column animation.
    setTimeout(() => window.dispatchEvent(new Event('resize')), 260);
  }
  root.querySelector('#calls-mini').addEventListener('click', () => {
    callsPinnedOpen = true;
    setCallsCollapsed(false);
  });

  // Ambulance arrived → the case closes and the screen resets for the next call.
  let closeTimer = null;
  let closeJobId = null;
  const closeBox = root.querySelector('#case-close');
  function startCaseClose() {
    if (closeTimer || closeJobId === state.currentJobId) return;
    closeJobId = state.currentJobId;
    renderCaseSummary();
    let left = 15;
    closeBox.hidden = false;
    const tick = () => {
      root.querySelector('#case-close-text').textContent = `Ambulance arrived · case closed. New call screen in ${left} s.`;
      if (left <= 0) return finishCaseClose();
      left -= 1;
      closeTimer = setTimeout(tick, 1000);
      return undefined;
    };
    tick();
  }
  async function renderCaseSummary() {
    const box = root.querySelector('#case-summary');
    const { jobs = [] } = await fetch('/api/dispatch/jobs').then((r) => r.json()).catch(() => ({}));
    const job = jobs.find((j) => j.id === closeJobId);
    const at = (st) => job?.history?.find((h) => h.status === st)?.at;
    const mmss = (ms) => (ms == null || ms < 0 ? '–' : `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`);
    const start = state.callStartedAt || job?.createdAt;
    const e = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const lang = CALL_LANGS.find((l) => l.code === state.lang)?.label || state.lang || '–';
    const qs = (state.clarificationHistory || []).length;
    const rows = [
      ['Incident', job?.destination?.name || state.candidates?.[0]?.name],
      ['Caller was at', state.callerPlace?.name || (state.answers?.samePlace === 'same' ? 'At the incident' : '–')],
      ['Language', lang],
      ['Questions asked', `${qs} of 4`],
      ['Call → ambulance assigned', mmss(start && job ? job.createdAt - start : null)],
      ['Ambulance', job?.unitLabel],
      ['Assigned → arrived', mmss(at('arrived') && job ? at('arrived') - job.createdAt : null)],
      ['Total', mmss(start && at('arrived') ? at('arrived') - start : null)],
    ];
    box.innerHTML = `<div class="case-sum-h">✅ Case closed${job ? ` · ${e(job.id)}` : ''}</div>
      <dl>${rows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v || '–')}</dd>`).join('')}</dl>
      <a href="/analytics" target="_blank" rel="noopener" class="case-sum-a">Open analytics ↗</a>`;
  }
  function finishCaseClose() {
    mapView.stopDrive?.();
    window.__thikanaPhoneLive = false;
    window.__thikanaRoadExtras = null;
    state.callStartedAt = null;
    clearTimeout(closeTimer);
    closeTimer = null;
    closeBox.hidden = true;
    root.querySelector('#clear-transcript-btn')?.click();
  }
  root.querySelector('#case-close-now').addEventListener('click', finishCaseClose);
  root.querySelector('#lc-new')?.addEventListener('click', () => root.querySelector('#clear-transcript-btn')?.click());
  root.querySelector('#clear-transcript-btn')?.addEventListener('click', () => {
    callClock.reset();
    const ov = root.querySelector('#map-loc-card'); if (ov) ov.hidden = true;
    const log = root.querySelector('#phone-convo-log');
    if (log) { log.id = 'lc-chat'; log.innerHTML = '<p class="lc-empty">Waiting for a call…<br><small>Scan the phone QR (📱 Phone mic) and say hello.</small></p>'; }
    root.querySelector('#ask-caller')?.remove();
  });
  root.querySelector('#clear-transcript-btn')?.addEventListener('click', () => { window.__thikanaPhoneLive = false; window.__thikanaRoadExtras = null; window.__thikanaPhoneLines = []; refreshDispatch(); });
  root.querySelector('#case-close-keep').addEventListener('click', () => {
    clearTimeout(closeTimer);
    closeTimer = null;
    closeBox.hidden = true;
  });

  async function refreshDispatch() {
    try {
      const [{ units = [] }, { jobs = [] }] = await Promise.all([
        fetch('/api/units').then((r) => r.json()),
        fetch('/api/dispatch/jobs').then((r) => r.json()),
      ]);
      bottomBar.setUnits(units);
      units.forEach((u) => mapView.setUnitPosition(u.id, u.label, u.position, u.status));
      if (state.currentJobId) bottomBar.setJob(jobs.find((j) => j.id === state.currentJobId) || null);
      jobStatus = jobs.find((j) => j.id === state.currentJobId)?.status || null;
      root.querySelector('#ops-units').textContent = String(units.filter((u) => u.available).length);
      root.querySelector('#ops-pending').textContent = String(jobs.filter((j) => j.status === 'assigned').length);
      root.querySelector('#ops-enroute').textContent = String(jobs.filter((j) => j.status === 'accepted').length);
      const calls = await fetch('/api/live-calls').then((r) => (r.ok ? r.json() : { calls: [] })).catch(() => ({ calls: [] }));
      const liveCount = (calls.calls || []).filter((c) => !['ended', 'closed', 'completed'].includes(c.status)).length + (window.__thikanaPhoneLive ? 1 : 0);
      root.querySelector('#ops-calls').textContent = String(liveCount);
      root.querySelector('#calls-mini-count').textContent = String(liveCount);
      // No phone call: the calls column folds to a thin strip; a call opens it again.
      if (!callsPinnedOpen) setCallsCollapsed(liveCount === 0);
      syncUI();
      if (jobStatus === 'arrived') startCaseClose();
    } catch (_e) { /* keep last view */ }
  }
  refreshDispatch();
  // Live push; slow polling only as a safety net if the socket is down.
  realtime.on('job:update', refreshDispatch);
  realtime.on('call:update', refreshDispatch); // a new phone call opens the calls column
  const unitLabels = {};
  realtime.on('unit:location', (u) => {
    mapView.setUnitPosition(u.unitId, unitLabels[u.unitId] || u.unitId, { ...u.position });
    if (u.jobId && u.jobId === bottomBar.currentJobId()) {
      bottomBar.setEta(u);
      // The driver is moving (simulated drive or live GPS): follow it on this map too.
      const dest = state.candidates?.[state.selectedIndex] || state.candidates?.[0];
      mapView.trackDrive({ jobId: u.jobId, label: unitLabels[u.unitId] || u.unitId, pos: u.position, dest, etaSeconds: u.etaSeconds, distanceMeters: u.distanceMeters });
    }
  });
  fetch('/api/units').then((r) => r.json()).then(({ units = [] }) => units.forEach((x) => { unitLabels[x.id] = x.label; })).catch(() => {});

  // ---- Talk to control: the ambulance crew and the dispatcher, by voice. ----
  let radioUnit = null; // who the dispatcher is talking to: last driver who spoke, else the assigned ambulance
  realtime.on('job:update', (j) => {
    // An ambulance accepted this call's job: open the radio to it.
    if (j?.id && j.id === bottomBar.currentJobId() && ['assigned', 'accepted', 'en_route'].includes(j.status)) {
      radioUnit = j.unitId;
      radio.hidden = false;
      radioTo();
    }
  });
  const radio = document.createElement('section');
  radio.id = 'radio-panel';
  radio.className = 'radio-panel';
  radio.hidden = true;
  radio.innerHTML = `<header><b>📻 Ambulance radio</b><span id="radio-to"></span><button type="button" id="radio-x" aria-label="Hide">✕</button></header>
    <div id="radio-log" class="radio-log"></div>
    <form id="radio-form"><input id="radio-input" autocomplete="off" placeholder="🎙 Reply to the driver (Wispr Flow)…"><button type="submit">Send</button></form>`;
  document.body.appendChild(radio);
  const radioLog = radio.querySelector('#radio-log');
  const radioLine = (who, text) => {
    const row = document.createElement('div');
    row.className = `radio-row ${who === 'Control' ? 'me' : ''}`;
    row.innerHTML = `<b></b> <span></span>`;
    row.querySelector('b').textContent = `${who}:`;
    row.querySelector('span').textContent = text;
    radioLog.appendChild(row);
    radioLog.scrollTop = radioLog.scrollHeight;
  };
  const radioTo = () => { radio.querySelector('#radio-to').textContent = radioUnit ? ` → ${unitLabels[radioUnit] || radioUnit}` : ''; };
  radio.querySelector('#radio-x').addEventListener('click', () => { radio.hidden = true; });
  realtime.on('radio', (m) => {
    const name = unitLabels[m.unitId] || m.unitId;
    if (m.from === 'driver') {
      radioUnit = m.unitId;
      radio.hidden = false;
      radioLine(`🚑 ${name}`, m.text);
      speaking('driver', 2500);
      try { speakPrompt(`${name} says: ${m.text}`); } catch (_e) { /* no voice */ }
    } else {
      radioLine('Control', m.text);
    }
    radioTo();
  });
  radio.querySelector('#radio-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const inp = radio.querySelector('#radio-input');
    const text = inp.value.trim();
    if (!text || !radioUnit) return;
    inp.value = '';
    await fetch('/api/radio/reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unitId: radioUnit, text }) }).catch(() => {});
  });
  realtime.on('connect', refreshDispatch);
  window.setInterval(refreshDispatch, 15000);

  if (statusResult.data) {
    state.dataset = statusResult.data;
    state.corridorId = statusResult.data.corridorId || null;
    mapView.setDataset(statusResult.data);
  }

  // Map area (view only): pick a city road to look at. Defaults to the last one used, else
  // Electronic City (the pitch example). Each new call still finds its own road.
  const areaSelect = mapView.areaSelect;
  async function showArea(id) {
    const data = await fetch(`/api/data?corridor=${encodeURIComponent(id)}`).then((r) => r.json()).catch(() => null);
    if (!data?.road) return;
    state.dataset = data;
    state.corridorId = id;
    mapView.setDataset(data);
    areaSelect.value = id;
    localStorage.setItem('thikana.area', id);
  }
  fetch('/api/corridors').then((r) => r.json()).then(({ corridors = [] }) => {
    if (!corridors.length) { areaSelect.hidden = true; return; }
    const byCity = {};
    for (const c of corridors) (byCity[c.city || 'Other'] ||= []).push(c);
    areaSelect.innerHTML = Object.keys(byCity).sort().map((city) => `<optgroup label="${city.replace(/[<>&"]/g, '')}">${
      byCity[city].map((c) => `<option value="${c.id.replace(/[<>&"]/g, '')}">${String(c.name).replace(/[<>&"]/g, '')}</option>`).join('')}</optgroup>`).join('');
    const saved = localStorage.getItem('thikana.area');
    const pick = [saved, 'bengaluru-hosur-road', state.corridorId].find((id) => id && corridors.some((c) => c.id === id));
    if (pick && pick !== state.corridorId) showArea(pick); else if (pick) areaSelect.value = pick;
  }).catch(() => { areaSelect.hidden = true; });
  areaSelect.addEventListener('change', () => { if (!state.locked && !state.convo) showArea(areaSelect.value); else areaSelect.value = state.corridorId || ''; });
}

window.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  const el = document.querySelector('#global-error-banner');
  if (el) {
    el.hidden = false;
    el.textContent = 'An unexpected error occurred. Please retry or reset the call.';
  }
});

bootstrapApp().catch(() => {
  const el = document.querySelector('#global-error-banner');
  if (el) {
    el.hidden = false;
    el.textContent = 'Failed to initialize dispatch workspace. Please refresh the page.';
  }
});

/** Demo controls: clean slate, or a realistic busy console in one click. */
function openDemoMenu() {
  const overlay = document.createElement('div');
  overlay.className = 'qr-overlay';
  overlay.innerHTML = `
    <div class="qr-card demo-card" role="dialog" aria-label="Demo controls">
      <button type="button" class="qr-close" aria-label="Close">✕</button>
      <h2>Demo controls</h2>
      <button type="button" class="btn btn-primary demo-act" data-act="scenario">Load 3 demo calls</button>
      <p class="qr-note">Hindi caller on the Hyderabad flyover (ready to confirm), Telugu caller mid-question,
        English caller near Silk Board, Bengaluru.</p>
      <button type="button" class="btn demo-act demo-danger" data-act="reset">Reset everything</button>
      <p class="qr-note">Clears calls, ambulance jobs, 112 handoffs and positions on every open screen.
        The audit log is kept (it is append-only).</p>
      <div class="qr-note" id="demo-msg" role="status"></div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelector('.qr-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('.demo-act').forEach((b) => b.addEventListener('click', async () => {
    const act = b.dataset.act;
    if (act === 'reset' && !window.confirm('Clear all calls and jobs on every screen?')) return;
    const msg = overlay.querySelector('#demo-msg');
    msg.textContent = act === 'reset' ? 'Resetting…' : 'Playing three callers…';
    const res = await fetch(`/api/demo/${act}`, { method: 'POST' });
    msg.textContent = res.ok ? 'Done.' : 'Failed: check you are logged in as dispatcher.';
    if (res.ok && act === 'scenario') setTimeout(close, 600);
  }));
}
