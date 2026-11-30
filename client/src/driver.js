/**
 * Driver dashboard (/driver): the ambulance crew's screen.
 * Polls the server for the unit's job, alerts on a new assignment, shows the confirmed
 * destination on a map with its uncertainty, and lets the crew mark Accepted / Arrived.
 * Units and jobs are simulated (in-memory on the server).
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { jobTimelineHtml } from './components/bottomBar.js';

const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pretty = (t) => String(t || '').replace(/_/g, ' ');

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.18, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.2);
    });
  } catch (_e) { /* audio unavailable */ }
  navigator.vibrate?.([200, 100, 200]);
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
      <div><div class="brand-name">Thikana Driver</div><div class="brand-sub" style="color:#8ea0b8">Ambulance crew · simulated</div></div>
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
    : '<span class="drv-tag new">NEW JOB</span>';
  let actions = '';
  if (!shared) {
    if (status === 'assigned') actions = '<button id="drv-accept" class="drv-btn accept">✓ Accept job</button>';
    else if (status === 'accepted') actions = '<button id="drv-arrive" class="drv-btn arrive">📍 Mark arrived</button>';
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
      </div>
      ${shared ? '' : `<div class="drv-steps" style="margin-top:14px">${jobTimelineHtml(status)}</div>`}
    </section>
    ${hasCoords ? '<div id="drv-map" class="drv-map"></div>' : ''}
    ${job.directions ? `<section class="drv-card"><div class="drv-dir-label">Directions</div><div class="drv-dir">${esc(job.directions)}</div>
      <div class="drv-note">This is a landmark reference. Confirm the exact spot with the caller on arrival.</div></section>` : ''}
    <div class="drv-actions">
      ${actions}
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
  if (mapEl) {
    const map = L.map(mapEl, { zoomControl: false, attributionControl: false }).setView([d.lat, d.lon], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
    if (Number(d.radiusMeters) > 0) {
      L.circle([d.lat, d.lon], { radius: Number(d.radiusMeters), color: '#e63946', weight: 1.5, fillOpacity: 0.12 }).addTo(map);
    }
    L.circleMarker([d.lat, d.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#e63946', fillOpacity: 1 }).addTo(map);
  }
  root.querySelector('#drv-speak')?.addEventListener('click', () => {
    const u = new SpeechSynthesisUtterance(job.directions || d.name);
    u.lang = 'en-IN';
    window.speechSynthesis?.cancel();
    window.speechSynthesis?.speak(u);
  });
  root.querySelector('#drv-accept')?.addEventListener('click', () => onStatus?.('accepted'));
  root.querySelector('#drv-arrive')?.addEventListener('click', () => onStatus?.('arrived'));
}

export function renderDriverDashboard(root) {
  document.body.classList.add('drv-body');
  document.title = 'Thikana Driver';
  const params = new URLSearchParams(window.location.search);
  let unitId = params.get('unit') || localStorage.getItem('thikana-unit') || 'AMB-01';

  root.innerHTML = `
    <div class="drv">
      ${topHtml(true)}
      <div class="drv-online"><span class="live-dot"></span><span id="drv-online-text">Online</span></div>
      <main id="drv-main" class="drv-main"></main>
      <div class="drv-foot">Jobs arrive from the Thikana dispatcher console · prototype, not connected to 112/108</div>
    </div>`;
  const mainEl = root.querySelector('#drv-main');
  const unitSel = root.querySelector('#drv-unit');
  const onlineText = root.querySelector('#drv-online-text');
  let sig = '';
  let seenJobId = null;

  fetch('/api/units').then((r) => r.json()).then(({ units = [] }) => {
    unitSel.innerHTML = units.map((u) => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join('');
    if (!units.some((u) => u.id === unitId) && units[0]) unitId = units[0].id;
    unitSel.value = unitId;
  }).catch(() => {});

  unitSel.addEventListener('change', () => {
    unitId = unitSel.value;
    localStorage.setItem('thikana-unit', unitId);
    sig = '';
    seenJobId = null;
    poll();
  });

  function waiting() {
    mainEl.innerHTML = `
      <section class="drv-card drv-wait">
        <div class="radar">🚑</div>
        <h2>Waiting for a job</h2>
        <p>New assignments from the dispatcher will appear here with an alert.</p>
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
      onlineText.textContent = `Online · ${unitId}`;
      const show = job && job.status !== 'cancelled' ? job : null;
      const nextSig = show ? `${show.id}:${show.status}` : 'none';
      if (nextSig === sig) return;
      sig = nextSig;
      if (!show) return waiting();
      if (show.status === 'assigned' && show.id !== seenJobId) beep();
      seenJobId = show.id;
      mainEl.innerHTML = jobCardHtml(show);
      bindJobCard(mainEl, show, (status) => setStatus(show, status));
    } catch (_e) {
      onlineText.textContent = 'Offline · retrying…';
    }
  }

  waiting();
  poll();
  window.setInterval(poll, 2000);
}
