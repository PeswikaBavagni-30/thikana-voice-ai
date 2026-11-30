import { LANGS } from '../voice/callScript.js';
const DEMO_CASES = [
  {
    id: 'clear',
    label: 'Clear match',
    phrase: 'Hyderabad side doosre petrol pump ke paas',
    urgent: false,
  },
  {
    id: 'ambiguous',
    label: 'Ambiguous',
    phrase: 'petrol bunk ke paas',
    urgent: false,
  },
  {
    id: 'noisy',
    label: 'Noisy',
    phrase: 'Bengaluru side dusra petrol bank',
    urgent: false,
  },
  {
    id: 'urgent',
    label: 'Urgent',
    phrase: 'saans nahi aa rahi, Hyderabad side pehla petrol pump ke paas',
    urgent: true,
  },
  {
    id: 'telugu',
    label: 'Telugu-English',
    phrase: 'Bengaluru vaipu moodo petrol bunk daggara',
    urgent: false,
  },
];

const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Renders the left-hand caller input (voice + typing), language toggle,
 * read-back Yes/No confirmation, demo shortcuts, parsed clue chips,
 * clarification prompt, and top-3 candidate list.
 */
export function mountControlsPanel(container, callbacks) {
  let selectedLang = 'te-IN';
  const speechSupported = Boolean(callbacks.speechSupported);
  const serverStt = callbacks.serverStt || 'none';
  const canVoice = speechSupported || serverStt !== 'none';

  container.innerHTML = `
    <div class="panel-head">
      <h2 class="panel-title"><span class="step-num">1</span>Caller</h2>
      <select id="lang-select" class="select" style="width:auto" aria-label="Caller language">
        ${LANGS.filter((l) => l.reviewed).map((l) => `<option value="${l.code}" ${l.code === 'te-IN' ? 'selected' : ''}>${l.label}</option>`).join('')}
        <optgroup label="Experimental">
          ${LANGS.filter((l) => !l.reviewed).map((l) => `<option value="${l.code}">${l.label}</option>`).join('')}
        </optgroup>
      </select>
    </div>

    <button id="mic-btn" type="button" class="mic-btn" ${canVoice ? '' : 'hidden'}>
      <span class="mic-icon">●</span><span class="mic-label">Start voice call</span>
    </button>
    <div id="voice-unsupported-note" class="voice-status is-warn" ${canVoice ? 'hidden' : ''}>
      Voice input isn't available in this browser. Type or dictate below.
    </div>
    <div id="voice-status-box" class="voice-status" hidden></div>

    <div class="divider">or type what the caller says</div>
    <textarea id="caller-transcript" class="textarea" placeholder="e.g. second petrol bunk tarvata school pakkana"></textarea>
    <div class="row" style="margin-top:8px">
      <button id="find-location-btn" type="button" class="btn btn-primary grow">Find location</button>
      <button id="clear-transcript-btn" type="button" class="btn">Reset</button>
    </div>

    <div class="divider">sample calls</div>
    <div class="samples">
      ${DEMO_CASES.map((item) => `<button type="button" class="sample-chip demo-btn ${item.urgent ? 'is-urgent' : ''}" data-demo-id="${item.id}">${item.label}</button>`).join('')}
    </div>

    <details class="settings">
      <summary>Settings</summary>
      <div class="inner">
        <label class="field" style="margin:0">
          <span class="field-label">Speech engine</span>
          <select id="stt-engine" class="select">
            <option value="browser" ${speechSupported ? '' : 'disabled'}>Browser speech (no key)</option>
            <option value="server" ${serverStt === 'none' ? 'disabled' : ''}>
              ${serverStt === 'sarvam' ? 'Sarvam AI' : serverStt === 'whisper' ? 'Whisper' : 'Sarvam / Whisper (key not set)'}
            </option>
          </select>
        </label>
        <label class="check"><input id="wispr-mode" type="checkbox" checked /> Auto-find when dictation pauses</label>
      </div>
    </details>
  `;

  const results = callbacks.resultsContainer || container;
  results.innerHTML = `
    <div class="panel-head">
      <h2 class="panel-title"><span class="step-num">2</span>Location</h2>
      <span id="result-state" class="badge">Waiting</span>
    </div>
    <div id="results-empty" class="empty">
      <div class="empty-icon">📍</div>
      <strong>No location yet</strong>
      Start a call, type a description, or open a phone call.
    </div>
    <div id="urgent-inline-banner" class="urgent-strip" hidden>⚠ Urgent — caller may need immediate help</div>
    <div id="readback-container" hidden></div>
    <div id="parsed-clues-wrap" class="chips" aria-label="Parsed clues"></div>
    <div id="uncertain-container" class="callout callout-warn" hidden></div>
    <div id="clarify-container" hidden></div>
    <div id="candidates-container"></div>
  `;
  const textarea = container.querySelector('#caller-transcript');
  const micBtn = container.querySelector('#mic-btn');
  const findBtn = container.querySelector('#find-location-btn');
  const engineSelect = container.querySelector('#stt-engine');
  const wisprToggle = container.querySelector('#wispr-mode');
  engineSelect.value = speechSupported ? 'browser' : 'server';
  if (!speechSupported && serverStt !== 'none') engineSelect.value = 'server';
  engineSelect.addEventListener('change', () => callbacks.onEngineChange?.(engineSelect.value));
  callbacks.onEngineChange?.(engineSelect.value);
  const clearBtn = container.querySelector('#clear-transcript-btn');
  const voiceStatusEl = container.querySelector('#voice-status-box');
  const readbackContainer = results.querySelector('#readback-container');
  const urgentBannerEl = results.querySelector('#urgent-inline-banner');
  const cluesWrap = results.querySelector('#parsed-clues-wrap');
  const uncertainContainer = results.querySelector('#uncertain-container');
  const clarifyContainer = results.querySelector('#clarify-container');
  const candidatesContainer = results.querySelector('#candidates-container');
  const resultsEmptyEl = results.querySelector('#results-empty');
  const resultStateEl = results.querySelector('#result-state');

  function setResultState(label, cls = '') {
    resultStateEl.textContent = label;
    resultStateEl.className = `badge ${cls}`;
  }

  const langSelect = container.querySelector('#lang-select');
  langSelect.addEventListener('change', () => {
    selectedLang = langSelect.value;
    const meta = LANGS.find((l) => l.code === selectedLang);
    if (meta?.example) textarea.placeholder = `e.g. ${meta.example}`;
    callbacks.onLangChange?.(selectedLang);
  });

  // Wispr Flow (and other OS dictation tools) insert text into the focused field.
  // When dictation pauses for 1.5s, auto-run the search so the flow stays hands-free.
  let wisprTimer = null;
  let lastSubmitted = '';
  textarea.addEventListener('input', () => {
    if (textarea.value.trim().length > 0) {
      callbacks.onFirstInput();
    }
    if (!wisprToggle.checked) return;
    window.clearTimeout(wisprTimer);
    wisprTimer = window.setTimeout(async () => {
      const text = textarea.value.trim();
      if (text.split(/\s+/).length < 3 || text === lastSubmitted) return;
      lastSubmitted = text;
      await callbacks.onFindLocation(text, selectedLang);
    }, 1500);
  });

  if (micBtn) {
    micBtn.addEventListener('click', () => {
      callbacks.onToggleMic(selectedLang);
    });
  }

  findBtn.addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (!text) return;
    callbacks.onFirstInput();
    findBtn.disabled = true;
    try {
      await callbacks.onFindLocation(text, selectedLang);
    } finally {
      findBtn.disabled = false;
    }
  });

  clearBtn.addEventListener('click', () => {
    textarea.value = '';
    callbacks.onClear();
  });

  container.querySelectorAll('.demo-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-demo-id');
      const found = DEMO_CASES.find((d) => d.id === id);
      if (!found) return;
      textarea.value = found.phrase;
      callbacks.onFirstInput();
      await callbacks.onFindLocation(found.phrase, selectedLang);
    });
  });

  function setTranscriptText(text) {
    textarea.value = text;
  }

  function focusTypingBox() {
    textarea.focus();
  }

  function setListeningState(isListening) {
    if (!micBtn) return;
    micBtn.classList.toggle('is-listening', isListening);
    micBtn.querySelector('.mic-label').textContent = isListening ? 'Listening… tap to stop' : 'Start voice call';
  }

  function setVoiceStatus(message, tone = 'default') {
    if (!message) {
      voiceStatusEl.hidden = true;
      voiceStatusEl.textContent = '';
      voiceStatusEl.className = 'voice-status';
      return;
    }
    voiceStatusEl.hidden = false;
    voiceStatusEl.textContent = message;
    voiceStatusEl.className = [
      'voice-status',
      tone === 'listening' ? 'is-listening' : '',
      tone === 'warn' ? 'is-warn' : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  function renderReadback(readbackText) {
    if (!readbackText) {
      readbackContainer.hidden = true;
      readbackContainer.innerHTML = '';
      return;
    }
    readbackContainer.hidden = false;
    readbackContainer.innerHTML = `
      <div class="callout callout-read">
        <div class="callout-title">Read back to caller</div>
        <div class="q">${esc(readbackText)}</div>
        <div class="opts">
          <button id="readback-yes-btn" type="button" class="btn btn-primary btn-sm">Yes · Haan</button>
          <button id="readback-no-btn" type="button" class="btn btn-sm">No · Nahi</button>
        </div>
      </div>`;
    readbackContainer.querySelector('#readback-yes-btn').addEventListener('click', () => callbacks.onReadbackConfirm());
    readbackContainer.querySelector('#readback-no-btn').addEventListener('click', () => callbacks.onReadbackReject());
  }

  const TYPE_ICON = { petrol_pump: '⛽', school: '🏫', temple: '🛕', hospital: '🏥', bus_stop: '🚏', junction: '🔀', landmark: '📌', custom: '⭐' };
  const pretty = (t) => String(t || '').replace(/_/g, ' ');
  const ORD = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);

  function renderParsedClues(parsed) {
    if (!parsed) {
      urgentBannerEl.hidden = true;
      cluesWrap.innerHTML = '';
      resultsEmptyEl.hidden = false;
      setResultState('Waiting');
      return;
    }
    resultsEmptyEl.hidden = true;
    urgentBannerEl.hidden = !parsed.urgent;
    const chips = [];
    if (parsed.direction) chips.push(`<span class="chip chip-dir">➜ ${esc(parsed.direction)}</span>`);
    for (const lm of parsed.landmarks || []) {
      const ord = lm.ordinal != null ? `${ORD(lm.ordinal)} ` : '';
      chips.push(`<span class="chip chip-lm">${TYPE_ICON[lm.type] || '📌'} ${esc(ord + pretty(lm.type))}</span>`);
      if (lm.relation) chips.push(`<span class="chip chip-rel">${esc(lm.relation)}</span>`);
    }
    for (const s of parsed.soft || []) chips.push(`<span class="chip chip-soft">${esc(s)}</span>`);
    cluesWrap.innerHTML = chips.length ? chips.join('') : '<span class="chip chip-soft">No landmark recognised</span>';
  }

  function renderUncertain(message, supportingRefs = []) {
    if (!message) {
      uncertainContainer.hidden = true;
      uncertainContainer.innerHTML = '';
      return;
    }
    uncertainContainer.hidden = false;
    const refs = Array.isArray(supportingRefs) && supportingRefs.length
      ? `<div class="refs">Nearby references: ${supportingRefs.map((r) => `${esc(r.name)} (${r.distanceToRoad}m)`).join(', ')}</div>`
      : '';
    uncertainContainer.innerHTML = `<div class="callout-title">Not enough evidence</div><div>${esc(message)}</div>${refs}`;
    setResultState('Needs info', 'badge-warn');
  }

  function renderClarification(clarification) {
    if (!clarification || !clarification.needed) {
      clarifyContainer.hidden = true;
      clarifyContainer.innerHTML = '';
      return;
    }
    clarifyContainer.hidden = false;
    const hasOptions = Array.isArray(clarification.options) && clarification.options.length > 0;
    clarifyContainer.innerHTML = `
      <div class="callout callout-ask">
        <div class="callout-title">Ask the caller</div>
        <div class="q">${esc(clarification.question)}</div>
        ${hasOptions
          ? `<div class="opts">${clarification.options.map((opt) => `<button type="button" class="btn btn-sm clarify-opt-btn" data-opt="${esc(opt)}">${esc(opt)}</button>`).join('')}</div>`
          : `<div class="row">
               <input id="clarify-extra-input" class="input grow" type="text" placeholder="Caller's answer…" />
               <button id="clarify-extra-submit" type="button" class="btn btn-primary btn-sm">Apply</button>
             </div>`}
      </div>`;
    setResultState('Clarifying', 'badge-blue');

    clarifyContainer.querySelectorAll('.clarify-opt-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        await callbacks.onAnswerClarification(clarification.id, btn.getAttribute('data-opt'));
      });
    });
    const extraInput = clarifyContainer.querySelector('#clarify-extra-input');
    const extraSubmit = clarifyContainer.querySelector('#clarify-extra-submit');
    if (extraInput && extraSubmit) {
      const submit = async () => {
        const val = extraInput.value.trim();
        if (!val) return;
        extraSubmit.disabled = true;
        await callbacks.onAnswerClarification(clarification.id, val);
      };
      extraSubmit.addEventListener('click', submit);
      extraInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    }
  }

  function renderCandidates(candidates = [], selectedIndex = 0, locked = false) {
    if (!candidates || candidates.length === 0) {
      candidatesContainer.innerHTML = '';
      return;
    }
    setResultState(locked ? 'Confirmed' : `${candidates.length} candidate${candidates.length > 1 ? 's' : ''}`, locked ? 'badge-ok' : 'badge-blue');

    candidatesContainer.innerHTML = `
      <div class="section-label"><span>Candidate locations</span><span>match score</span></div>
      <div class="cands">
        ${candidates.map((c, idx) => {
          // matchScore is the normalised evidence share (0–0.95), NOT a probability.
          const score = Math.round((c.matchScore ?? c.confidence ?? 0) * 100);
          const isSel = idx === selectedIndex;
          const isLocked = locked && isSel;
          const rel = c.relevanceClass || 'roadside';
          const relBadge = rel === 'roadside'
            ? `<span class="badge badge-ok">Roadside ${c.distanceToRoad ?? '?'}m</span>`
            : `<span class="badge badge-warn">${esc(pretty(rel))} ${c.distanceToRoad ?? '?'}m</span>`;
          const src = c.dataSource === 'sample' ? '<span class="badge badge-warn">DEMO DATA</span>'
            : c.dataSource === 'dispatcher' ? '<span class="badge">Saved</span>'
            : '<span class="badge">OSM</span>';
          const ev = (c.matchedClues || []).slice(0, 3).join(' · ') || 'category match';
          return `
            <button type="button" class="cand ${isSel ? 'is-selected' : ''} ${isLocked ? 'is-locked' : ''}" data-cand-idx="${idx}">
              <div class="cand-head">
                <span class="cand-rank">${isLocked ? '✓' : idx + 1}</span>
                <span class="cand-name">${TYPE_ICON[c.type] || '📌'} ${esc(c.name)}</span>
                <span class="score" title="Relative evidence share among top candidates — not a probability">${score}</span>
              </div>
              <div class="cand-meta">${relBadge}<span class="badge">±${c.radiusMeters ?? '?'}m</span><span class="badge">${esc(c.direction || '')}</span>${src}</div>
              ${isLocked
                ? '<div class="cand-confirmed">Confirmed by dispatcher · landmark reference, verify exact spot on arrival</div>'
                : `<div class="cand-ev">${esc(ev)}</div>`}
            </button>`;
        }).join('')}
      </div>
      <div class="footnote">Pins mark landmarks, not exact incident spots. Match score compares candidates; it is not a probability.</div>
    `;
    candidatesContainer.querySelectorAll('.cand').forEach((card) => {
      card.addEventListener('click', () => callbacks.onSelectCandidate(Number(card.getAttribute('data-cand-idx'))));
    });
  }

  return {
    getSelectedLang: () => selectedLang,
    setTranscriptText,
    focusTypingBox,
    setListeningState,
    setVoiceStatus,
    renderReadback,
    renderParsedClues,
    renderUncertain,
    renderClarification,
    renderCandidates,
  };
}
