/**
 * Driver dashboard (/driver): the ambulance crew's screen.
 * Polls the server for the unit's job, alerts on a new assignment, shows the confirmed
 * destination on a map with its uncertainty, and lets the crew mark Accepted / Arrived.
 * Units and jobs are simulated (in-memory on the server).
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { jobTimelineHtml } from './components/bottomBar.js';
import { connectRealtime, logout } from './session.js';
import { ambulanceIcon, formatDistance, formatEta } from './components/ambulanceMarker.js';
import { createVoiceEngine, isSpeechRecognitionSupported } from './voice/voiceEngine.js';

const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pretty = (t) => String(t || '').replace(/_/g, ' ');

let audioCtx = null;
function ctx() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch (_e) { /* none */ }
  return audioCtx;
}
/** Two-tone ambulance siren, ~2.4 s. */
function siren() {
  const c = ctx();
  if (!c) return;
  if (c.state === 'suspended') c.resume();
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sawtooth';
  const t0 = c.currentTime;
  for (let i = 0; i < 4; i += 1) {
    o.frequency.setValueAtTime(960, t0 + i * 0.6);
    o.frequency.setValueAtTime(720, t0 + i * 0.6 + 0.3);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.12, t0 + 0.05);
  g.gain.setValueAtTime(0.12, t0 + 2.3);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.4);
  o.connect(g).connect(c.destination);
  o.start(t0);
  o.stop(t0 + 2.45);
  navigator.vibrate?.([400, 150, 400, 150, 400]);
}

/** Single-destination view opened from a shared link (?driver=1&lat=…). */
export function renderSharedDriverLink(root, params) {
  document.body.classList.add('drv-body');
  const lat = Number(params.get('lat'));
  const lon = Number(params.get('lon'));
  const job = {
    destination: { name: params.get('name') || 'Landmark reference', lat, lon, radiusMeters: params.get('r') || null, type: '' },
    directions: params.get('d') || '',
  };
  root.innerHTML = `
    <div class="drv">
      ${topHtml(false)}
      <main class="drv-main">${jobCardHtml(job, { shared: true })}</main>
      <div class="drv-foot">Shared destination link · prototype</div>
    </div>`;
  bindJobCard(root, job);
}

function topHtml(withUnit = true) {
  return `
    <header class="drv-top">
      <div class="brand-mark">T</div>
      <div><div class="brand-name">Thikana Driver</div><div class="brand-sub">Ambulance crew</div></div>
      ${withUnit ? '<select id="drv-unit" class="drv-unit" aria-label="Your unit"></select>' : ''}
    </header>`;
}

function jobCardHtml(job, { shared = false } = {}) {
  const d = job.destination;
  const hasCoords = Number.isFinite(d.lat) && Number.isFinite(d.lon);
  const status = job.status;
  const tag = shared ? '<span class="drv-tag new">DESTINATION</span>'
    : job.urgent ? '<span class="drv-tag urgent">URGENT</span>'
    : status === 'arrived' ? '<span class="drv-tag ok">ARRIVED</span>'
    : status === 'assigned' ? '<span class="drv-tag new">🚨 NEW EMERGENCY</span>' : '<span class="drv-tag new">EN ROUTE</span>';
  let actions = '';
  if (!shared) {
    if (status === 'assigned') actions = '<button id="drv-accept" class="drv-btn accept drv-big">✓ ACCEPT JOB</button>';
    else if (status === 'accepted') actions = '<button id="drv-arrive" class="drv-btn arrive drv-big">📍 MARK ARRIVED</button>';
    else if (status === 'arrived') actions = '<div class="drv-btn done">✓ Arrived · job complete</div>';
  }
  return `
    <section class="drv-card">
      <div class="drv-alert">${tag}<span class="drv-job-id">${esc(job.id || '')}</span></div>
      <div class="drv-dest">${esc(d.name)}</div>
      <div class="drv-type">${esc(pretty(d.type))}</div>
      <div class="drv-facts">
        <div class="drv-fact"><span>Coordinates</span><b>${hasCoords ? `${d.lat.toFixed(5)}, ${d.lon.toFixed(5)}` : '—'}</b></div>
        <div class="drv-fact"><span>Search radius</span><b>±${esc(d.radiusMeters ?? '?')} m</b></div>
        ${!shared && ['assigned', 'accepted'].includes(status) ? `<div class="drv-fact"><span>ETA</span><b id="drv-eta">${esc(formatEta(job.etaSeconds) || '—')}</b></div>
        <div class="drv-fact"><span>Distance</span><b id="drv-dist">${esc(formatDistance(job.distanceMeters) || '—')}</b></div>` : ''}
      </div>
      ${!shared && ['assigned', 'accepted'].includes(status) ? '<div id="drv-gps" class="drv-gps">📡 Location sharing starts when you accept</div>' : ''}
      ${shared ? '' : `<div class="drv-steps" style="margin-top:14px">${jobTimelineHtml(status)}</div>`}
    </section>
    ${hasCoords ? '<div id="drv-map" class="drv-map"></div>' : ''}
    ${job.directions ? `<section class="drv-card"><div class="drv-dir-label">Directions</div><div class="drv-dir">${esc(job.directions)}</div>
      <div class="drv-note">This is a landmark reference. Confirm the exact spot with the caller on arrival.</div></section>` : ''}
    <div class="drv-actions">
      ${actions}
      ${!shared && status === 'accepted' ? '<button id="drv-sim" class="drv-btn nav" type="button">▶ Simulate drive</button>' : ''}
      <div class="drv-row">
        ${hasCoords ? `<a class="drv-btn nav" href="https://www.google.com/maps/dir/?api=1&destination=${d.lat},${d.lon}" target="_blank" rel="noopener">🧭 Navigate</a>` : ''}
        <button id="drv-speak" class="drv-btn nav">🔊 Read aloud</button>
      </div>
      <div id="drv-err" class="drv-err"></div>
    </div>`;
}

function bindJobCard(root, job, onStatus) {
  const d = job.destination;
  const mapEl = root.querySelector('#drv-map');
  let map = null;
  let amb = null;
  let fitted = false;
  if (mapEl) {
    map = L.map(mapEl, { zoomControl: false }).setView([d.lat, d.lon], 15);
    L.tileLayer('/tiles/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    if (Number(d.radiusMeters) > 0) {
      L.circle([d.lat, d.lon], { radius: Number(d.radiusMeters), color: '#e63946', weight: 1.5, fillOpacity: 0.12 }).addTo(map);
    }
    L.circleMarker([d.lat, d.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#e63946', fillOpacity: 1 }).addTo(map);
  }
  /** Moves the ambulance marker and refreshes ETA / distance. */
  function setAmbulance({ lat, lon, etaSeconds, distanceMeters }) {
    if (map && Number.isFinite(lat) && Number.isFinite(lon)) {
      if (!amb) amb = L.marker([lat, lon], { icon: ambulanceIcon() }).addTo(map);
      else amb.setLatLng([lat, lon]);
      if (!fitted) {
        map.fitBounds(L.latLngBounds([[lat, lon], [d.lat, d.lon]]).pad(0.25));
        fitted = true;
      }
    }
    const etaEl = root.querySelector('#drv-eta');
    const distEl = root.querySelector('#drv-dist');
    if (etaEl && etaSeconds != null) etaEl.textContent = formatEta(etaSeconds) || '—';
    if (distEl && distanceMeters != null) distEl.textContent = formatDistance(distanceMeters) || '—';
  }
  if (job.unitLocation) setAmbulance({ ...job.unitLocation, etaSeconds: job.etaSeconds, distanceMeters: job.distanceMeters });
  root.querySelector('#drv-speak')?.addEventListener('click', () => {
    const u = new SpeechSynthesisUtterance(job.directions || d.name);
    u.lang = 'en-IN';
    window.speechSynthesis?.cancel();
    window.speechSynthesis?.speak(u);
  });
  root.querySelector('#drv-accept')?.addEventListener('click', () => onStatus?.('accepted'));
  root.querySelector('#drv-arrive')?.addEventListener('click', () => onStatus?.('arrived'));
  root.querySelector('#drv-sim')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = '▶ Driving (simulated)…';
    await fetch(`/api/driver/jobs/${encodeURIComponent(job.id)}/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds: 45 }),
    }).catch(() => {});
  });
  return { setAmbulance };
}

export function renderDriverDashboard(root, { user = null } = {}) {
  document.body.classList.add('drv-body');
  document.title = 'Thikana Driver';
  const params = new URLSearchParams(window.location.search);
  // A logged-in driver is bound to one unit; without auth the crew picks a unit.
  const lockedUnit = user?.role === 'driver' ? user.unitId : null;
  let unitId = params.get('unit') || lockedUnit || localStorage.getItem('thikana-unit') || 'AMB-01';

  root.innerHTML = `
    <div class="drv">
      ${topHtml(true)}
      <div class="drv-online"><span class="live-dot"></span><span id="drv-online-text">Online</span>${user ? ' · <button id="drv-logout" class="drv-link" type="button">Log out</button>' : ''}</div>
      <main id="drv-main" class="drv-main"></main>
      <section id="drv-talk" class="drv-talk" aria-label="Talk to control">
        <div id="drv-talk-log" class="drv-talk-log"></div>
        <form id="drv-talk-form" class="drv-talk-form">
          <button id="drv-talk-mic" type="button" class="drv-talk-mic" aria-label="Talk to control">🎙<small>Talk</small></button>
          <input id="drv-talk-input" autocomplete="off" placeholder="Talk to control… (or Wispr Flow keyboard)">
          <button type="submit">Send</button>
        </form>
      </section>
      <button id="drv-duty" class="drv-duty" type="button"><b>Go on duty</b><span>Tap once so the siren can sound when a job arrives</span></button>
    </div>`;
  const mainEl = root.querySelector('#drv-main');

  // ---- Talk to control: speak, it goes to the dispatcher; control's reply is spoken out loud (hands-free). ----
  const talkVoice = createVoiceEngine();
  const talkLog = root.querySelector('#drv-talk-log');
  const talkInput = root.querySelector('#drv-talk-input');
  const talkMic = root.querySelector('#drv-talk-mic');
  const talkLine = (who, text) => {
    const row = document.createElement('div');
    row.className = `drv-talk-row ${who === 'You' ? 'me' : ''}`;
    row.innerHTML = '<b></b> <span></span>';
    row.querySelector('b').textContent = `${who}:`;
    row.querySelector('span').textContent = text;
    talkLog.appendChild(row);
    talkLog.scrollTop = talkLog.scrollHeight;
  };
  const talkSend = async (text) => {
    const t = String(text || '').trim();
    if (!t) return;
    talkLine('You', t);
    const r = await fetch('/api/driver/talk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unitId, text: t }) }).catch(() => null);
    if (!r?.ok) talkLine('⚠', 'Not sent. Check the connection.');
  };
  root.querySelector('#drv-talk-form').addEventListener('submit', (e) => {
    e.preventDefault();
    talkSend(talkInput.value);
    talkInput.value = '';
  });
  let talking = false;
  if (!isSpeechRecognitionSupported()) talkMic.disabled = true;
  talkMic.addEventListener('click', () => {
    if (talking) { talkVoice.finishListening(); return; }
    talkVoice.stopSpeaking();
    talking = true;
    talkMic.classList.add('on');
    talkInput.placeholder = 'Listening… tap 🎙 when done';
    const done = () => { talking = false; talkMic.classList.remove('on'); talkInput.placeholder = 'Talk to control… (or Wispr Flow keyboard)'; };
    talkVoice.startListening({
      lang: 'en-IN',
      pauseMs: 2500,
      onInterim: (t) => { talkInput.value = t; },
      onFinal: ({ transcript }) => { done(); talkInput.value = ''; talkSend(transcript); },
      onSilence: () => { talkVoice.stopListening(); done(); },
      onError: () => done(),
      onEnd: () => done(),
    });
  });
  const hearControl = (m) => {
    if (m?.unitId !== unitId || m.from !== 'control') return;
    talkLine('Control', m.text);
    talkVoice.speak(`Control: ${m.text}`, { lang: 'en-IN' });
  };
  const dutyBtn = root.querySelector('#drv-duty');
  dutyBtn.addEventListener('click', () => { const c = ctx(); c?.resume(); dutyBtn.remove(); });
  let sirenTimer = null;
  const stopSiren = () => { window.clearInterval(sirenTimer); sirenTimer = null; document.body.classList.remove('drv-ringing'); };
  const startSiren = () => {
    if (sirenTimer) return;
    siren();
    document.body.classList.add('drv-ringing');
    sirenTimer = window.setInterval(siren, 3500);
  };
  const unitSel = root.querySelector('#drv-unit');
  const onlineText = root.querySelector('#drv-online-text');
  let sig = '';
  let seenJobId = null;
  let card = null;

  // Phone GPS → server every ~3 s while a job is accepted (the ambulance is moving).
  let gpsWatch = null;
  let lastSent = 0;
  function setGpsNote(text) {
    const el = mainEl.querySelector('#drv-gps');
    if (el) el.textContent = text;
  }
  function startGps() {
    if (gpsWatch != null) return;
    if (!navigator.geolocation) { setGpsNote('📡 GPS not available on this device. Use Simulate drive for demos.'); return; }
    gpsWatch = navigator.geolocation.watchPosition(
      (p) => {
        setGpsNote(`📡 Sharing live location (±${Math.round(p.coords.accuracy)} m)`);
        if (Date.now() - lastSent < 3000) return;
        lastSent = Date.now();
        fetch('/api/driver/location', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ unitId, lat: p.coords.latitude, lon: p.coords.longitude, speed: p.coords.speed, heading: p.coords.heading, accuracy: p.coords.accuracy }),
        }).catch(() => {});
      },
      () => setGpsNote('📡 No GPS fix (needs HTTPS + location permission). Use Simulate drive for demos.'),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
  }
  function stopGps() {
    if (gpsWatch != null) navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null;
  }

  fetch('/api/units').then((r) => r.json()).then(({ units = [] }) => {
    unitSel.innerHTML = units.map((u) => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join('');
    if (!units.some((u) => u.id === unitId) && units[0]) unitId = units[0].id;
    unitSel.value = unitId;
  }).catch(() => {});
  root.querySelector('#drv-logout')?.addEventListener('click', logout);

  // Live push for this unit's jobs; reconnect when the crew switches unit.
  let socket = null;
  let live = false;
  function connect() {
    socket?.close();
    socket = connectRealtime({
      role: 'driver',
      unitId,
      onStatus: (online) => {
        live = online;
        onlineText.textContent = `${online ? 'Live' : 'Reconnecting…'} · ${unitId}`;
      },
    });
    socket.on('job:update', (j) => { if (j.unitId === unitId) poll(); });
    socket.on('unit:location', (u) => { if (u.unitId === unitId) card?.setAmbulance({ ...u.position, etaSeconds: u.etaSeconds, distanceMeters: u.distanceMeters }); });
    socket.on('connect', poll);
    socket.on('radio', hearControl);
  }

  unitSel.addEventListener('change', () => {
    unitId = unitSel.value;
    localStorage.setItem('thikana-unit', unitId);
    sig = '';
    seenJobId = null;
    connect();
    poll();
  });

  function waiting() {
    const label = unitSel?.selectedOptions?.[0]?.textContent || unitId;
    mainEl.innerHTML = `
      <section class="drv-card drv-standby">
        <div class="drv-sb-ic">🚑</div>
        <div class="drv-meta"><span class="live-dot"></span> READY · STANDING BY</div>
        <h2>${label.replace(/[<>&]/g, '')}</h2>
        <p>No active job. A new emergency will ring the siren here, with the exact spot and directions.</p>
        <ul class="drv-sb-tips">
          <li>🎙 Tap the mic below to talk to control</li>
          <li>📍 Your GPS is shared only while on a job</li>
        </ul>
      </section>`;
  }

  async function setStatus(job, status) {
    const errEl = mainEl.querySelector('#drv-err');
    try {
      const res = await fetch(`/api/driver/jobs/${encodeURIComponent(job.id)}/status`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      poll();
    } catch (e) {
      if (errEl) errEl.textContent = `Could not update: ${e.message}`;
    }
  }

  async function poll() {
    try {
      const res = await fetch(`/api/driver/${encodeURIComponent(unitId)}/job`);
      const { job } = await res.json();
      onlineText.textContent = `${live ? 'Live' : 'Online'} · ${unitId}`;
      const show = job && job.status !== 'cancelled' ? job : null;
      const nextSig = show ? `${show.id}:${show.status}` : 'none';
      if (nextSig === sig) return;
      sig = nextSig;
      if (!show) { stopGps(); stopSiren(); card = null; return waiting(); }
      if (show.status === 'assigned') startSiren(); else stopSiren();
      seenJobId = show.id;
      mainEl.innerHTML = jobCardHtml(show);
      card = bindJobCard(mainEl, show, (status) => setStatus(show, status));
      if (show.status === 'accepted') startGps(); else stopGps();
    } catch (_e) {
      onlineText.textContent = 'Offline · retrying…';
    }
  }

  waiting();
  connect();
  poll();
  window.setInterval(poll, 15000); // fallback only; jobs arrive by push
}
