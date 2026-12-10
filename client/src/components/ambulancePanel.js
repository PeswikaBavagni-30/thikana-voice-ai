/**
 * "Nearby ambulances": after the incident pin is confirmed, shows available units ranked by
 * road ETA (POST /api/ambulances/recommend), highlights the recommended one, lists busy /
 * off-duty units as excluded, and lets the dispatcher assign with one click.
 * All units are demo data: the panel says so.
 */
import { formatDistance, formatEta } from './ambulanceMarker.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_WORD = { available: 'Available', busy: 'Busy', off_duty: 'Off duty', on_job: 'On a job' };
const SHOW = 4;

/**
 * @param {HTMLElement} el
 * @param {{ onAssign: (unitId: string) => Promise<{error?: string}|void>, onFocus?: (c: object|null) => void }} callbacks
 */
export function mountAmbulancePanel(el, callbacks) {
  let data = null;
  let assigned = null; // unit id (or true) once a unit is assigned
  let showAll = false;

  function render() {
    if (!data) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    if (data.loading) {
      el.innerHTML = '<div class="reco-head"><b>🚑 Nearby ambulances</b></div><p class="reco-note">Finding available ambulances and road ETAs…</p>';
      return;
    }
    if (data.error) {
      el.innerHTML = `<div class="reco-head"><b>🚑 Nearby ambulances</b></div><p class="feedback is-err">${esc(data.error)}</p>`;
      return;
    }
    if (assigned) {
      const u = (data.candidates || []).find((c) => c.id === assigned);
      el.innerHTML = `<div class="reco-head"><b>🚑 Ambulance assigned</b></div>
        <p class="reco-inc">${u ? `${esc(u.label)} · ${esc(formatEta(u.etaSeconds))} road ETA at assignment · ${esc(u.vehicleType)}` : 'See the job status below.'}</p>`;
      return;
    }
    const cands = data.candidates || [];
    const list = showAll ? cands : cands.slice(0, SHOW);
    const cards = list.map((c) => {
      const best = c.id === data.recommended;
      return `<div class="reco-card${best ? ' is-best' : ''}" data-id="${esc(c.id)}">
        <div class="reco-top"><b>${esc(c.label)}</b>${best ? '<span class="reco-badge">Recommended</span>' : `<span class="reco-rank">#${c.rank}</span>`}</div>
        <div class="reco-eta"><span class="reco-min">${esc(formatEta(c.etaSeconds) || '?')}</span>
          <span class="reco-sub">road ETA · ${esc(formatDistance(c.distanceMeters))} · ${esc(c.vehicleType)}</span></div>
        <div class="reco-meta">${esc(STATUS_WORD[c.status] || c.status)} · ${esc(String(c.station || '').replace(/\s*\(demo\)/i, ''))}</div>
        <div class="reco-why">${esc(c.reason)}</div>
        ${assigned ? '' : `<button type="button" class="btn btn-sm ${best ? 'btn-danger' : 'btn-ghost'} reco-assign" data-id="${esc(c.id)}">Assign ${esc(c.label)}</button>`}
      </div>`;
    }).join('');
    const more = cands.length > SHOW
      ? `<button type="button" class="btn btn-sm btn-ghost reco-more">${showAll ? 'Show fewer' : `Show all ${cands.length} available`}</button>` : '';
    const excluded = (data.excluded || []).slice(0, 4).map((u) =>
      `<div class="reco-card is-out"><div class="reco-top"><b>${esc(u.label)}</b><span class="reco-out">${esc(STATUS_WORD[u.status] || u.status)}</span></div>
       <div class="reco-meta">${esc(u.reason)} · excluded from assignment · ${esc(formatDistance(u.straightMeters))} away</div></div>`).join('');
    el.innerHTML = `
      <div class="reco-head"><b>🚑 Nearby ambulances</b></div>
      <p class="reco-inc">Incident: ${esc(data.incident?.name || `${data.incident?.lat?.toFixed(5)}, ${data.incident?.lon?.toFixed(5)}`)}</p>
      ${cands.length ? cards + more : `<p class="feedback is-err">No available ambulance within ${Math.round((data.searchRadiusMeters || 0) / 1000)} km.</p>`}
      ${excluded ? `<div class="reco-sub-title">Not available</div>${excluded}` : ''}
      <div class="feedback reco-feedback"></div>`;
  }

  el.addEventListener('click', async (e) => {
    const more = e.target.closest('.reco-more');
    if (more) { showAll = !showAll; render(); return; }
    const btn = e.target.closest('.reco-assign');
    if (btn) {
      btn.disabled = true;
      const res = await callbacks.onAssign(btn.dataset.id);
      if (res?.error) {
        const fb = el.querySelector('.reco-feedback');
        fb.className = 'feedback is-err reco-feedback';
        fb.textContent = res.error;
        btn.disabled = false;
      }
      return;
    }
    const card = e.target.closest('.reco-card[data-id]');
    if (card) callbacks.onFocus?.((data?.candidates || []).find((c) => c.id === card.dataset.id) || null);
  });

  return {
    setLoading() { data = { loading: true }; assigned = null; showAll = false; render(); },
    setResult(r) { data = r; render(); },
    setError(msg) { data = { error: msg }; render(); },
    setAssigned(v) { assigned = v || null; render(); },
    clear() { data = null; assigned = null; render(); },
  };
}
