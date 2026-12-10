/**
 * Mock 112/108 receiver (/erss): shows the incident packets Thikana hands over, exactly as a
 * control room's system would receive them. Clearly labelled as a simulation.
 */
import { connectRealtime, ensureLogin } from './session.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TYPE = {
  'incident.located': ['📍 Location confirmed', 'erss-loc'],
  'incident.unit_assigned': ['🚑 Unit assigned', 'erss-unit'],
  'incident.status': ['↻ Status update', 'erss-status'],
};

export async function renderErss(root) {
  document.body.classList.add('erss-body');
  document.title = 'Simulated 112/108 receiver';
  await ensureLogin({ role: 'dispatcher', title: 'Simulated 112 receiver' });
  root.innerHTML = `
    <div class="erss">
      <div class="erss-banner">SIMULATED 112 / 108 RECEIVER · not connected to the real emergency network</div>
      <header class="erss-head">
        <h1>Incoming incident packets</h1>
        <span id="erss-target" class="erss-pill"></span>
      </header>
      <p class="erss-sub">Thikana sends a <code>thikana.incident/v1</code> packet when a dispatcher confirms a location, assigns an ambulance, and on each status change. In a real deployment these go to the state ERSS / 108 operator system.</p>
      <div id="erss-list" class="erss-list"></div>
    </div>`;
  const list = root.querySelector('#erss-list');

  function card(p) {
    const [label, cls] = TYPE[p.type] || [p.type, ''];
    const loc = p.location;
    return `
      <article class="erss-card ${cls}">
        <div class="erss-row"><b>${esc(label)}</b><span class="erss-id">${esc(p.incidentId)}</span><span class="erss-time">${esc(new Date(p.sentAt).toLocaleTimeString())}</span></div>
        <div class="erss-grid">
          ${loc ? `<div><span>Landmark</span>${esc(loc.landmark)} (${esc(loc.landmarkType)})</div>
          <div><span>Coordinates</span>${Number(loc.lat).toFixed(5)}, ${Number(loc.lon).toFixed(5)} · ±${esc(loc.uncertaintyMeters ?? '?')} m</div>` : ''}
          ${p.caller ? `<div><span>Caller</span>${esc(p.source.channel)} · ${esc(p.caller.language)}${p.caller.urgent ? ' · <b class="erss-urgent">URGENT</b>' : ''}${p.caller.gpsShared ? ' · GPS shared' : ''}</div>` : ''}
          ${p.unit ? `<div><span>Unit</span>${esc(p.unit.label)} · ${esc(p.unit.status)}${p.unit.etaSeconds != null ? ` · ETA ${Math.round(p.unit.etaSeconds / 60)} min` : ''}</div>` : ''}
        </div>
        ${p.transcript?.length ? `<div class="erss-quote">“${esc(p.transcript.join(' · '))}”</div>` : ''}
        <details><summary>Raw packet (JSON)</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>
      </article>`;
  }

  let packets = [];
  async function load() {
    const res = await fetch('/api/erss/inbox').then((r) => r.json()).catch(() => ({ packets: [] }));
    packets = (res.packets || []).map((x) => x.packet);
    root.querySelector('#erss-target').textContent = res.target === 'http' ? 'Delivery: HTTP endpoint (HANDOFF_URL)' : 'Delivery: built-in mock';
    render();
  }
  function render() {
    list.innerHTML = packets.length ? packets.map(card).join('') : '<div class="erss-empty">No packets yet. Confirm a call on the dispatcher console.</div>';
  }
  const socket = connectRealtime({ role: 'dispatcher' });
  socket.on('erss:packet', (p) => { packets.unshift(p); render(); });
  socket.on('connect', load);
  load();
}
