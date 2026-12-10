/**
 * Admin (/admin): corridor manager.
 *  - list every corridor (city, landmarks, verified)
 *  - preview a corridor on the map (road line + landmarks)
 *  - generate a new corridor for any road from two ends (place names or "lat,lon"), live progress
 *  - mark generated corridors as reviewed (verified)
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { connectRealtime, currentUser, ensureLogin, logout } from './session.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = { petrol_pump: '#f97316', school: '#3b82f6', temple: '#a855f7', hospital: '#ec4899', bus_stop: '#0ea5e9', junction: '#14b8a6' };

/** "12.91, 77.62" → {lat, lon}; anything else is a place name. */
function parseEnd(v) {
  const m = String(v).trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : { place: String(v).trim() };
}

export async function renderAdmin(root) {
  document.body.classList.add('admin-body');
  document.title = 'Thikana Admin · Corridors';
  await ensureLogin({ role: 'admin', title: 'Thikana Admin' });
  const user = currentUser();

  root.innerHTML = `
    <div class="adm">
      <header class="adm-head">
        <div class="brand-mark">T</div>
        <div><h1>Corridors</h1><div class="adm-sub">Roads Thikana can resolve landmarks on</div></div>
        <a class="adm-link" href="/console">← Dispatcher</a>
        ${user ? '<button id="adm-logout" class="adm-link" type="button">Log out</button>' : ''}
      </header>
      <div class="adm-grid">
        <section class="adm-card">
          <div class="adm-row"><h2>Loaded corridors</h2><span id="adm-count" class="adm-pill"></span></div>
          <div id="adm-list" class="adm-list"></div>
        </section>
        <section class="adm-card adm-map-card">
          <div class="adm-row"><h2 id="adm-map-title">Preview</h2><span id="adm-map-meta" class="adm-sub"></span></div>
          <div id="adm-map" class="adm-map"></div>
        </section>
        <section class="adm-card">
          <h2>Add a road anywhere in India</h2>
          <form id="adm-form" class="adm-form">
            <label>Road name<input name="name" required placeholder="e.g. Hosur Road" /></label>
            <label>City<input name="city" placeholder="e.g. Bengaluru" /></label>
            <label>From (place or lat,lon)<input name="from" required placeholder="e.g. Silk Board, Bengaluru" /></label>
            <label>To (place or lat,lon)<input name="to" required placeholder="e.g. Electronic City, Bengaluru" /></label>
            <label>Names callers use (comma separated)<input name="aliases" placeholder="hosur road, silk board" /></label>
            <button class="btn btn-primary" type="submit">Generate corridor</button>
            <p class="adm-sub">Traces the road with OSRM and fetches landmarks from OpenStreetMap (about 15–60 s). Max 80 km.</p>
          </form>
          <div id="adm-jobs" class="adm-jobs"></div>
        </section>
      </div>
    </div>`;
  root.querySelector('#adm-logout')?.addEventListener('click', logout);

  const map = L.map(root.querySelector('#adm-map')).setView([20.5, 78.9], 5);
  L.tileLayer('/tiles/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  let corridors = [];
  let selected = null;

  async function preview(id) {
    selected = id;
    const d = await fetch(`/api/data?corridor=${encodeURIComponent(id)}`).then((r) => r.json());
    layer.clearLayers();
    const line = L.polyline(d.road.points, { color: '#ef4444', weight: 5 }).addTo(layer);
    for (const lm of d.landmarks) {
      if (lm.relevanceClass === 'contextual') continue;
      L.circleMarker([lm.lat, lm.lon], { radius: 5, weight: 1, color: '#fff', fillColor: COLORS[lm.type] || '#64748b', fillOpacity: 0.95 })
        .bindTooltip(`${esc(lm.name)} · ${esc(lm.type)} · ${esc(lm.relevanceClass)}`).addTo(layer);
    }
    L.marker(d.road.points[0]).bindTooltip(esc(d.road.endA), { permanent: true }).addTo(layer);
    L.marker(d.road.points[d.road.points.length - 1]).bindTooltip(esc(d.road.endB), { permanent: true }).addTo(layer);
    map.fitBounds(line.getBounds().pad(0.1));
    root.querySelector('#adm-map-title').textContent = d.corridorName;
    const near = d.landmarks.filter((l) => ['roadside', 'roadside_extended'].includes(l.relevanceClass)).length;
    root.querySelector('#adm-map-meta').textContent = `${d.landmarks.length} landmarks · ${near} on the road · ${d.road.endA} ↔ ${d.road.endB}`;
    renderList();
  }

  function renderList() {
    root.querySelector('#adm-count').textContent = `${corridors.length} roads · ${new Set(corridors.map((c) => c.city).filter(Boolean)).size} cities`;
    const byCity = {};
    corridors.forEach((c) => { (byCity[c.city || 'Other'] ||= []).push(c); });
    root.querySelector('#adm-list').innerHTML = Object.entries(byCity).map(([city, list]) => `
      <div class="adm-city">${esc(city)}</div>
      ${list.map((c) => `
        <div class="adm-item ${c.id === selected ? 'is-on' : ''}" data-id="${esc(c.id)}">
          <div class="adm-name">${esc(c.name)} ${c.isDefault ? '<span class="adm-tag">default</span>' : ''}</div>
          <div class="adm-sub">${c.landmarks} landmarks · ${esc(c.endA)} ↔ ${esc(c.endB)}</div>
          <div class="adm-actions">
            ${c.verified ? '<span class="adm-ok">✓ reviewed</span>'
              : `<span class="adm-warn">needs review</span><button type="button" class="btn btn-sm adm-verify" data-id="${esc(c.id)}">Mark reviewed</button>`}
          </div>
        </div>`).join('')}`).join('');
    root.querySelectorAll('.adm-item').forEach((el) => el.addEventListener('click', (e) => {
      if (!e.target.classList.contains('adm-verify')) preview(el.dataset.id);
    }));
    root.querySelectorAll('.adm-verify').forEach((b) => b.addEventListener('click', async () => {
      await fetch(`/api/admin/corridors/${encodeURIComponent(b.dataset.id)}/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verified: true }),
      });
      load();
    }));
  }

  const jobsEl = root.querySelector('#adm-jobs');
  const jobs = new Map();
  function renderJobs() {
    jobsEl.innerHTML = [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).map((j) => `
      <div class="adm-job is-${esc(j.status)}">
        <b>${esc(j.spec.name)}</b> · ${esc(j.status)}
        <div class="adm-sub">${esc(j.error || j.steps.at(-1)?.msg || '')}</div>
        ${j.result ? `<div class="adm-sub">${j.result.landmarks} landmarks · <a href="#" data-id="${esc(j.result.id)}" class="adm-open">preview</a></div>` : ''}
      </div>`).join('');
    jobsEl.querySelectorAll('.adm-open').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); preview(a.dataset.id); }));
  }

  async function load() {
    const res = await fetch('/api/admin/corridors').then((r) => r.json()).catch(() => ({}));
    corridors = res.corridors || [];
    (res.jobs || []).forEach((j) => jobs.set(j.id, j));
    renderList();
    renderJobs();
    if (!selected && corridors[0]) preview(corridors.find((c) => c.isDefault)?.id || corridors[0].id);
  }

  // Opened from a call card ("➕ Add this road"): start from the place the caller named.
  const pre = new URLSearchParams(window.location.search);
  if (pre.get('from')) {
    const form = root.querySelector('#adm-form');
    form.from.value = pre.get('from');
    form.name.focus();
  }

  root.querySelector('#adm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      name: f.get('name'), city: f.get('city'),
      from: parseEnd(f.get('from')), to: parseEnd(f.get('to')), aliases: f.get('aliases'),
    };
    const res = await fetch('/api/admin/corridors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { jobsEl.insertAdjacentHTML('afterbegin', `<div class="adm-job is-failed">${esc(data.error || 'Failed')}</div>`); return; }
    jobs.set(data.job.id, data.job);
    renderJobs();
  });

  const socket = connectRealtime({ role: 'dispatcher' });
  socket.on('corridor:job', (j) => {
    jobs.set(j.id, j);
    renderJobs();
    if (j.status === 'done') { load(); preview(j.result.id); }
  });
  load();
}
