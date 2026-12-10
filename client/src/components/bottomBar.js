/**
 * Builds human-readable landmark-style driver directions from the parsed clues,
 * road corridor, and confirmed candidate pin.
 * Preserves the distinction between the landmark reference and estimated incident area.
 */
export function buildDriverDirections({ parsed, candidate, road }) {
  if (!candidate) return '';

  // A candidate on another corridor (e.g. Hosur Road while the map shows the flyover) carries
  // its own road name and direction: never describe it with the loaded road's end labels.
  const otherRoad = candidate.roadName && candidate.roadName !== road?.name;
  const roadName = candidate.roadName || road?.name || 'the highway';
  const dirPhrase = otherRoad
    ? candidate.directionLabel || 'the reported direction'
    : candidate.directionLabel ||
      (parsed?.direction && parsed.direction !== 'highway'
        ? parsed.direction
        : candidate.direction === 'reverse'
          ? road?.endA || 'reverse'
          : road?.endB || 'forward');

  const sideText = candidate.side ? `on the ${candidate.side} side` : '';
  const rel = candidate.locationContext?.relation;
  const radiusNote = candidate.radiusMeters ? ` (±${candidate.radiusMeters}m search area)` : '';

  let actionPhrase;
  if (candidate.anchorOffset) {
    const a = candidate.anchorOffset;
    actionPhrase = `Proceed along ${roadName} on the carriageway heading ${dirPhrase}; incident reported about ${a.offsetMeters} m ${a.relation} ${a.anchorName}${radiusNote}.`;
  } else if (rel === 'after') {
    actionPhrase = `Proceed along ${roadName} (${dirPhrase}) past ${candidate.name} ${sideText}; incident reported ahead of this landmark${radiusNote}.`;
  } else if (rel === 'before') {
    actionPhrase = `Proceed along ${roadName} (${dirPhrase}) approaching ${candidate.name} ${sideText}; incident reported before reaching this landmark${radiusNote}.`;
  } else if (rel === 'opposite') {
    actionPhrase = `Proceed to ${candidate.name} on ${roadName} (${dirPhrase}); incident reported opposite this landmark — verify carriageway on approach${radiusNote}.`;
  } else if (rel === 'between' && candidate.supportingReferences?.length >= 2) {
    const [a, b] = candidate.supportingReferences;
    actionPhrase = `Proceed along ${roadName} (${dirPhrase}) between ${a.name} and ${b.name}, near ${candidate.name} ${sideText}${radiusNote}.`;
  } else {
    actionPhrase = `Head towards ${dirPhrase} on ${roadName} to ${candidate.name} (${candidate.type.replace('_', ' ')}) ${sideText}${radiusNote}.`;
  }

  // Coordinates are shown separately; the driver's origin is never invented.
  return `${actionPhrase.replace(/\s+/g, ' ').trim()} Starting location unknown; verify the exact spot on arrival.`;
}

const escHtml = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const JOB_STEPS = [
  ['assigned', 'Assigned'],
  ['accepted', 'Accepted'],
  ['arrived', 'Arrived'],
];

/** Renders an assigned → accepted → arrived progress strip. */
export function jobTimelineHtml(status) {
  const idx = JOB_STEPS.findIndex(([s]) => s === status);
  return JOB_STEPS.map(([, label], i) => {
    const cls = i < idx || status === 'arrived' ? 'is-done' : i === idx ? 'is-now' : '';
    return `<div class="tl-step ${cls}"><div class="tl-bar"></div>${label}</div>`;
  }).join('');
}

/**
 * Renders the dispatch card: call-to-confirm timer, Confirm / Not right, and after
 * confirmation the destination, directions, ambulance assignment with live job status,
 * share links and optional session-only pin naming.
 *
 * @param {HTMLElement} container
 * @param {{
 *   onConfirm: () => void,
 *   onNotRight: () => void,
 *   onSavePinName: (name: string) => Promise<boolean>,
 *   onAssign?: (unitId: string) => Promise<{ error?: string } | void>,
 *   onCancelJob?: (jobId: string) => Promise<void>,
 * }} callbacks
 */
export function mountBottomBar(container, callbacks) {
  container.innerHTML = `
    <div class="panel" aria-label="Dispatch">
      <div class="panel-head">
        <h2 class="panel-title"><span class="step-num">3</span>Dispatch</h2>
        <span class="timer">⏱ <span id="dispatch-timer">00:00.0</span></span>
      </div>
      <span id="timer-state-badge" hidden></span>
      <div class="dispatch-actions">
        <button id="confirm-location-btn" type="button" class="btn btn-primary btn-lg" disabled>✓ Confirm selected location</button>
        <button id="not-right-btn" type="button" class="btn btn-lg" disabled title="Ask the caller for another landmark">Not right</button>
      </div>

      <div id="confirmed-block" hidden>
        <div class="ok-banner" style="margin-top:0">
          <div class="big">📍 Location confirmed</div>
          <div class="small" id="time-to-pin"></div>
        </div>
        <dl id="driver-handoff-meta" class="dest"></dl>
        <div id="driver-directions-banner" class="directions"></div>

        <div class="assign">
          <div id="amb-reco" class="reco" hidden></div>
          <details class="manual-assign" hidden>
            <summary>Choose any unit manually</summary>
            <div class="row" style="margin-top:8px">
              <select id="unit-select" class="select grow" aria-label="Ambulance unit"></select>
              <button id="assign-btn" type="button" class="btn btn-danger">Assign</button>
            </div>
          </details>
          <div id="job-box" hidden>
            <div class="job-line" style="margin-top:10px">
              <span id="job-label"></span>
              <button id="cancel-job-btn" type="button" class="btn btn-sm btn-ghost">Cancel</button>
            </div>
            <div id="job-timeline" class="timeline"></div>
            <div class="job-eta-row">
              <span id="job-eta" class="job-eta"></span>
              <button id="sim-drive-btn" type="button" class="btn btn-sm btn-ghost" title="For indoor demos without GPS: drives the ambulance along the road">▶ Simulate drive</button>
            </div>
          </div>
          <div id="assign-feedback" class="feedback" style="margin-top:6px"></div>
        </div>

        <div id="share-row" class="links">
          <a id="open-driver-link" class="btn btn-sm" target="_blank" rel="noopener" hidden>Open driver app ↗</a>
          <a id="maps-nav-link" class="btn btn-sm" target="_blank" rel="noopener">Google Maps</a>
          <a id="whatsapp-link" class="btn btn-sm" target="_blank" rel="noopener">WhatsApp</a>
          <button id="copy-link-btn" type="button" class="btn btn-sm">Copy link</button>
          <span id="share-feedback" class="feedback"></span>
        </div>

        <details class="settings">
          <summary>Name this spot</summary>
          <div class="inner">
            <div class="row">
              <input id="save-pin-name-input" class="input grow" type="text" placeholder="Local name, e.g. Raju Chowk" />
              <button id="save-pin-name-btn" type="button" class="btn btn-sm">Save</button>
            </div>
            <span id="save-pin-feedback" class="feedback"></span>
          </div>
        </details>
      </div>
    </div>
  `;

  const $ = (sel) => container.querySelector(sel);
  const timerEl = $('#dispatch-timer');
  const confirmBtn = $('#confirm-location-btn');
  const notRightBtn = $('#not-right-btn');
  const confirmedBlock = $('#confirmed-block');
  const directionsEl = $('#driver-directions-banner');
  const handoffMetaEl = $('#driver-handoff-meta');
  const savePinInput = $('#save-pin-name-input');
  const savePinBtn = $('#save-pin-name-btn');
  const savePinFeedback = $('#save-pin-feedback');
  const timeToPinEl = $('#time-to-pin');
  const mapsNavLink = $('#maps-nav-link');
  const copyLinkBtn = $('#copy-link-btn');
  const whatsappLink = $('#whatsapp-link');
  const openDriverLink = $('#open-driver-link');
  const shareFeedback = $('#share-feedback');
  const unitSelect = $('#unit-select');
  const assignBtn = $('#assign-btn');
  const assignFeedback = $('#assign-feedback');
  const jobBox = $('#job-box');
  const jobLabel = $('#job-label');
  const jobTimeline = $('#job-timeline');
  const cancelJobBtn = $('#cancel-job-btn');
  const jobEta = $('#job-eta');
  const simDriveBtn = $('#sim-drive-btn');

  let currentShareUrl = '';
  let lastDirections = '';
  let mapsUrl = '';
  /** One driver page: once a unit is assigned, every share points at the driver app for that unit. */
  function syncShare() {
    const driverUrl = currentJob ? `${window.location.origin}/driver?unit=${encodeURIComponent(currentJob.unitId)}` : '';
    openDriverLink.hidden = !driverUrl;
    if (driverUrl) openDriverLink.href = driverUrl;
    currentShareUrl = driverUrl || mapsUrl;
    whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(`${lastDirections}
${currentShareUrl}`)}`;
  }
  let currentJob = null;
  let isLocked = false;

  copyLinkBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(currentShareUrl);
      shareFeedback.textContent = 'Copied';
    } catch (_e) {
      shareFeedback.textContent = currentShareUrl;
    }
  });

  let startMs = null;
  let intervalId = null;

  function formatElapsed(ms) {
    const totalTenths = Math.floor(ms / 100);
    const tenths = totalTenths % 10;
    const totalSeconds = Math.floor(totalTenths / 10);
    const secs = totalSeconds % 60;
    const mins = Math.floor(totalSeconds / 60);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  function startTimer() {
    if (startMs !== null) return;
    startMs = performance.now();
    intervalId = window.setInterval(() => {
      if (startMs !== null) timerEl.textContent = formatElapsed(performance.now() - startMs);
    }, 100);
  }

  function stopTimer() {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    const elapsed = startMs !== null ? performance.now() - startMs : 0;
    if (startMs !== null) timerEl.textContent = formatElapsed(elapsed);
    setConfirmedAfter(elapsed);
    return elapsed;
  }

  /** Shows how long the call took to reach a confirmed location (hidden if unknown). */
  function setConfirmedAfter(ms) {
    timeToPinEl.textContent = ms >= 1000 ? `Confirmed ${(ms / 1000).toFixed(1)}s after the call started.` : '';
  }

  function resetTimer() {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    startMs = null;
    timerEl.textContent = '00:00.0';
    savePinInput.value = '';
    savePinFeedback.textContent = '';
    timeToPinEl.textContent = '';
    shareFeedback.textContent = '';
    assignFeedback.textContent = '';
    setJob(null);
  }

  function updateState({ hasCandidates, locked, directionsText, shareUrl = '', candidate = null }) {
    isLocked = Boolean(locked);
    lastDirections = directionsText || '';
    confirmBtn.disabled = !hasCandidates || locked;
    notRightBtn.disabled = !hasCandidates || locked;
    container.querySelector('.dispatch-actions').hidden = Boolean(locked);
    confirmedBlock.hidden = !locked;
    if (!locked) {
      directionsEl.textContent = '';
      handoffMetaEl.innerHTML = '';
      return;
    }
    if (candidate && typeof candidate.lat === 'number') mapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${candidate.lat},${candidate.lon}`;
    syncShare();
    directionsEl.textContent = directionsText || '';
    directionsEl.hidden = !directionsText;
    if (candidate && typeof candidate.lat === 'number' && typeof candidate.lon === 'number') {
      mapsNavLink.href = `https://www.google.com/maps/dir/?api=1&destination=${candidate.lat},${candidate.lon}`;
      handoffMetaEl.innerHTML = `
        <dt>Landmark</dt><dd>${escHtml(candidate.name)}</dd>
        <dt>Coordinates</dt><dd>${candidate.lat.toFixed(5)}, ${candidate.lon.toFixed(5)}</dd>
        <dt>Uncertainty</dt><dd>±${candidate.radiusMeters ?? '?'} m</dd>`;
    }
  }

  function setUnits(units = []) {
    const prev = unitSelect.value;
    unitSelect.innerHTML = units
      .map((u) => `<option value="${escHtml(u.id)}" ${u.available ? '' : 'disabled'}>${escHtml(u.label)} · ${u.available ? 'free' : escHtml(String(u.status || 'busy').replace('_', ' '))}</option>`)
      .join('');
    const firstFree = units.find((u) => u.available);
    if (prev && units.some((u) => u.id === prev && u.available)) unitSelect.value = prev;
    else if (firstFree) unitSelect.value = firstFree.id;
    assignBtn.disabled = !firstFree || Boolean(currentJob && ['assigned', 'accepted'].includes(currentJob.status));
  }

  function setJob(job) {
    currentJob = job;
    syncShare();
    jobBox.hidden = !job;
    if (!job) {
      assignBtn.disabled = false;
      return;
    }
    const active = ['assigned', 'accepted'].includes(job.status);
    assignBtn.disabled = active;
    cancelJobBtn.hidden = !active;
    const word = { assigned: 'waiting for driver', accepted: 'driver on the way', arrived: 'arrived at location', cancelled: 'cancelled' }[job.status] || job.status;
    jobLabel.innerHTML = `${escHtml(job.unitLabel)} · <span style="color:var(--ink-2)">${escHtml(word)}</span>`;
    jobTimeline.innerHTML = job.status === 'cancelled' ? '' : jobTimelineHtml(job.status);
    // The demo drive starts only after the driver accepts (as a real crew would).
    simDriveBtn.hidden = job.status !== 'accepted';
    setEta(active ? job : null);
  }

  assignBtn.addEventListener('click', async () => {
    if (!isLocked || !unitSelect.value) return;
    assignBtn.disabled = true;
    assignFeedback.className = 'feedback';
    assignFeedback.textContent = '';
    const res = await callbacks.onAssign?.(unitSelect.value);
    if (res?.error) {
      assignFeedback.className = 'feedback is-err';
      assignFeedback.textContent = res.error;
      assignBtn.disabled = false;
    }
  });

  /** Shows "ETA 4 min · 3.2 km" for the active job (updated live from unit:location). */
  function setEta(info) {
    const eta = info?.etaSeconds;
    if (eta == null) { jobEta.textContent = info ? 'ETA: waiting for ambulance location' : ''; return; }
    const min = eta < 60 ? `${Math.max(1, Math.round(eta))} s` : `${Math.round(eta / 60)} min`;
    const dist = Number.isFinite(info.distanceMeters)
      ? ` · ${info.distanceMeters < 1000 ? `${Math.round(info.distanceMeters)} m` : `${(info.distanceMeters / 1000).toFixed(1)} km`}` : '';
    jobEta.textContent = `ETA ${min}${dist}`;
  }

  simDriveBtn.addEventListener('click', async () => {
    if (!currentJob) return;
    simDriveBtn.disabled = true;
    await callbacks.onSimulateDrive?.(currentJob.id);
    setTimeout(() => { simDriveBtn.disabled = false; }, 3000);
  });

  cancelJobBtn.addEventListener('click', async () => {
    if (currentJob) await callbacks.onCancelJob?.(currentJob.id);
  });

  confirmBtn.addEventListener('click', () => callbacks.onConfirm());
  notRightBtn.addEventListener('click', () => callbacks.onNotRight());

  savePinBtn.addEventListener('click', async () => {
    const name = savePinInput.value.trim();
    if (!name) {
      savePinFeedback.textContent = 'Enter a name first.';
      return;
    }
    savePinBtn.disabled = true;
    try {
      const ok = await callbacks.onSavePinName?.(name);
      if (ok) {
        savePinFeedback.textContent = `Saved "${name}" for this session.`;
        savePinInput.value = '';
      }
    } finally {
      savePinBtn.disabled = false;
    }
  });

  return { startTimer, stopTimer, resetTimer, updateState, setUnits, setJob, setConfirmedAfter, setEta, recoEl: $('#amb-reco'), currentJobId: () => currentJob?.id || null };
}
