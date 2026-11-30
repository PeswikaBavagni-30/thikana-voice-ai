import './styles/theme.css';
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
  if (window.location.pathname.startsWith('/driver')) {
    renderDriverDashboard(root);
    return;
  }
  if (urlParams.get('driver') === '1') {
    renderSharedDriverLink(root, urlParams);
    return;
  }

  const health = await fetch('/api/health')
    .then((r) => r.json())
    .catch(() => ({}));
  const serverStt = health?.stt || 'none';

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">T</div>
        <div>
          <div class="brand-name">Thikana</div>
          <div class="brand-sub">Emergency location by voice</div>
        </div>
      </div>
      <nav class="tabs" aria-label="Views">
        <a class="tab is-active" href="/">Dispatcher</a>
        <a class="tab" href="/driver" target="_blank" rel="noopener">Driver app ↗</a>
      </nav>
      <div class="topbar-right">
        <span id="header-urgent-badge" class="urgent-flag" hidden>URGENT CALL</span>
        <span id="sys-pill" class="sys-pill"><span class="dot"></span><span id="sys-pill-text">Connecting…</span></span>
        <button id="mute-voice-btn" type="button" class="icon-btn" title="Mute the assistant's voice">🔊 Voice on</button>
      </div>
    </header>
    <div id="prototype-note-banner" class="sample-banner" hidden></div>
    <div id="global-error-banner" class="error-banner" role="alert" hidden></div>

    <main class="console-grid">
      <aside class="col">
        <div id="live-calls-panel" class="panel panel-fill"></div>
      </aside>
      <section id="map-panel" class="col col-map" aria-label="Map"></section>
      <aside class="col col-scroll">
        <div id="controls-panel" class="panel"></div>
        <div id="result-panel" class="panel"></div>
        <div id="bottom-bar-mount"></div>
      </aside>
    </main>
    <footer class="console-foot">Prototype · phone calls and ambulances are simulated · not connected to 112</footer>
    <div id="status-panel" hidden></div>
  `;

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
    engine: speechSupported ? 'browser' : 'server',
    transcript: '',
  };

  function voiceAvailable() {
    return state.engine === 'server' ? serverStt !== 'none' : speechSupported;
  }

  let mapView;
  let controlsPanel;
  let bottomBar;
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
    controlsPanel.renderReadback(state.readbackText);
    controlsPanel.renderUncertain(state.uncertainMessage, state.supportingReferences);
    controlsPanel.renderClarification(state.clarification);

    const showCandidates =
      state.locked || hasConfidentPin() || state.clarification?.exhausted ? state.candidates : [];
    const visibleCandidates = state.insufficientEvidence ? [] : showCandidates;

    controlsPanel.renderCandidates(visibleCandidates, state.selectedIndex, state.locked);
    mapView.setCandidates(visibleCandidates, state.selectedIndex, state.locked);

    const activeCand = visibleCandidates[state.selectedIndex] || visibleCandidates[0] || null;
    const directionsText =
      state.locked && activeCand
        ? buildDriverDirections({
            parsed: state.parsed,
            candidate: activeCand,
            road: state.dataset?.road,
          })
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

  async function applyResolutionResult(resolved, fromVoice) {
    if (!resolved) return;
    if (state.locked && state.activeCallStatus === 'dispatcher_confirmed') {
      return; // Stale resolution must never overwrite a newer dispatcher confirmation.
    }
    state.candidates = resolved.candidates || [];
    state.supportingReferences = resolved.supportingReferences || [];
    state.insufficientEvidence = Boolean(resolved.insufficientEvidence);
    state.clarification = resolved.clarification || null;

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
        parsed: state.parsed,
        answers: state.answers,
        clarificationHistory: state.clarificationHistory,
        phoneLocation: state.phoneLocation,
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

  async function findLocation(text, lang) {
    if (!String(text || '').trim()) {
      showFriendlyError('Please enter or speak a landmark description first.');
      return;
    }
    voice.stopListening();
    state.lang = lang;
    state.activeCallId = null;
    state.activeCallStatus = null;
    state.locked = false;
    state.answers = {};
    state.clarificationHistory = [];
    state.supportingReferences = [];
    state.insufficientEvidence = false;
    state.selectedIndex = 0;
    state.readbackText = null;
    state.uncertainMessage = null;
    controlsPanel.setVoiceStatus('Finding location…', 'listening');

    const parsed = await runParseOnly(text, lang);
    controlsPanel.setVoiceStatus('');
    if (!parsed) return;
    state.parsed = parsed;
    state.transcript = text;
    await resolveCurrentParsed(false);
    speakFirstAidIfUrgent(text);
  }

  async function answerClarification(questionId, answer, fromVoice = false) {
    if (!state.parsed) return;
    voice.stopListening();
    state.locked = false;
    state.selectedIndex = 0;

    const clarified = await apiJson('/api/clarify', {
      method: 'POST',
      body: JSON.stringify({
        parsed: state.parsed,
        answers: state.answers,
        clarificationHistory: state.clarificationHistory,
        questionId,
        answer,
        phoneLocation: state.phoneLocation,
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
      state.lang = lang;
    },
    onFirstInput: () => bottomBar.startTimer(),
    onToggleMic: (lang) => {
      state.lang = lang;
      bottomBar.startTimer();
      if (state.listening) {
        voice.stopListening();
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
    onReadbackConfirm: () => confirmReadback(false),
    onReadbackReject: () => rejectReadback(voiceAvailable()),
    onFindLocation: findLocation,
    onAnswerClarification: (id, ans) => answerClarification(id, ans, false),
    onSelectCandidate: selectCandidate,
    onClear: () => {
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

  bottomBar = mountBottomBar(root.querySelector('#bottom-bar-mount'), {
    onAssign: async (unitId) => {
      const activeCand = state.candidates[state.selectedIndex] || state.candidates[0];
      if (!state.locked || !activeCand) return { error: 'Confirm a location first.' };
      const directions = buildDriverDirections({ parsed: state.parsed, candidate: activeCand, road: state.dataset?.road });
      try {
        const res = await fetch('/api/dispatch/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            unitId,
            // Phone calls: the server uses its own confirmed record for this call.
            callId: state.activeCallStatus === 'dispatcher_confirmed' ? state.activeCallId : null,
            destination: activeCand,
            directions,
            urgent: Boolean(state.parsed?.urgent),
          }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) return { error: body.error || `Assignment failed (HTTP ${res.status}).` };
        state.currentJobId = body.job.id;
        bottomBar.setJob(body.job);
        refreshDispatch();
        return {};
      } catch (_e) {
        return { error: 'Could not reach the server.' };
      }
    },
    onCancelJob: async (jobId) => {
      await fetch(`/api/dispatch/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(() => {});
      refreshDispatch();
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

  mountLiveCallsPanel(root.querySelector('#live-calls-panel'), {
    onLoadCall: (call, selectedCandidateId) => {
      voice.stopListening();
      state.activeCallId = call.id;
      state.activeCallStatus = call.status;
      state.lang = call.lang;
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
  async function refreshDispatch() {
    try {
      const [{ units = [] }, { jobs = [] }] = await Promise.all([
        fetch('/api/units').then((r) => r.json()),
        fetch('/api/dispatch/jobs').then((r) => r.json()),
      ]);
      bottomBar.setUnits(units);
      if (state.currentJobId) bottomBar.setJob(jobs.find((j) => j.id === state.currentJobId) || null);
    } catch (_e) { /* keep last view */ }
  }
  refreshDispatch();
  window.setInterval(refreshDispatch, 2000);

  if (statusResult.data) {
    state.dataset = statusResult.data;
    mapView.setDataset(statusResult.data);
  }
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
