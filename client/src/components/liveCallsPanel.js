/**
 * Live phone-calls panel: polls /api/live-calls (fed by the simulated telephony bridge)
 * so the dispatcher sees each call's transcript, clues, clarification progress and
 * candidates, and can explicitly select and confirm one.
 *
 * Call status values:
 *   active               — call in progress
 *   pending_dispatcher   — caller acknowledged location; awaiting dispatcher action
 *   dispatcher_confirmed — dispatcher explicitly confirmed a selected candidate
 *   needs_dispatcher     — clarification exhausted or turn limit hit; human takes over
 *   dropped              — caller hung up or review timed out
 *
 * Explicit candidate selection is required: never silently confirms candidates[0].
 */
const esc = (t) =>
  String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const STATUS = {
  active:               ['badge-blue',   'On call',        'st-active'],
  pending_dispatcher:   ['badge-warn',   'Needs review',   'st-pending'],
  dispatcher_confirmed: ['badge-ok',     'Confirmed',      'st-confirmed'],
  confirmed:            ['badge-ok',     'Confirmed',      'st-confirmed'],
  needs_dispatcher:     ['badge-urgent', 'Take over',      'st-needs'],
  dropped:              ['badge',        'Dropped',        ''],
};

function clueSummary(parsed, route) {
  // The road line below already shows a named place when there is a corridor.
  const placeShown = route?.corridor && ['named', 'both'].includes(route.mode);
  if (placeShown && !parsed?.landmarks?.length && !parsed?.direction) return '';
  if (!parsed) return route?.placeQuery ? `Named place: “${route.placeQuery}”` : 'Listening…';
  const parts = [];
  for (const lm of parsed.landmarks || []) {
    const ord = lm.ordinal ? `#${lm.ordinal} ` : '';
    parts.push(`${ord}${lm.type.replace('_', ' ')}${lm.relation ? ` (${lm.relation})` : ''}`);
  }
  if (parsed.direction) parts.push(`→ ${parsed.direction}`);
  if (!parts.length && route?.placeQuery) return `Named place: “${route.placeQuery}”`;
  return parts.length ? parts.join(' · ') : 'No landmark yet';
}

const shortId = (id) => String(id || '').slice(-6);

export function mountLiveCallsPanel(container, { onLoadCall, onCallConfirmed, realtime } = {}) {
  container.innerHTML = `
    <div class="panel-head">
      <h2 class="panel-title"><span class="live-dot"></span>Incoming calls</h2>
      <span id="live-calls-count" class="badge">0</span>
    </div>
    <div id="live-calls-list" class="calls col-scroll" style="flex:1"></div>
  `;
  const listEl = container.querySelector('#live-calls-list');
  const countEl = container.querySelector('#live-calls-count');
  let latest = [];
  let lastSig = '';
  const selectedByCall = new Map();
  const expandedCalls = new Set();
  const errorByCall = new Map();

  const EMPTY = `
    <div class="empty">
      <div class="empty-icon">📞</div>
      <strong>Waiting for calls</strong>
      Phone and caller-app calls appear here.<br/>Use <b>Caller QR</b> or run <code>npm run simulate-call</code>
    </div>`;

  function render() {
    const open = latest.filter((c) => c.status === 'pending_dispatcher' || c.status === 'needs_dispatcher').length;
    countEl.textContent = open ? `${open} need action` : String(latest.length);
    countEl.className = open ? 'badge badge-warn' : 'badge';
    if (!latest.length) {
      listEl.innerHTML = EMPTY;
      return;
    }

    listEl.innerHTML = latest
      .map((c, i) => {
        const [cls, label, stripe] = STATUS[c.status] || STATUS.active;
        const last = c.transcript[c.transcript.length - 1]?.text || '…';
        const isExpanded = expandedCalls.has(c.id);
        const selectedId = selectedByCall.get(c.id) || null;
        const callError = errorByCall.get(c.id) || null;
        const canPick = c.status === 'pending_dispatcher' && c.candidates?.length;

        const picker = canPick
          ? `<div class="pick">
              ${c.candidates.map((cand, idx) => `
                <label class="pick-opt ${selectedId === cand.id ? 'is-picked' : ''}">
                  <input type="radio" name="cand-${esc(c.id)}" value="${esc(cand.id)}" data-call-id="${esc(c.id)}" ${selectedId === cand.id ? 'checked' : ''} />
                  <div>
                    <div class="pick-name">${idx + 1}. ${esc(cand.name)} <span class="score">${Math.round((cand.matchScore ?? cand.confidence ?? 0) * 100)}</span></div>
                    <div class="pick-sub">${esc(cand.type.replace('_', ' '))} · ${cand.distanceToRoad != null ? `${cand.distanceToRoad}m from road · ` : ''}±${cand.radiusMeters ?? '?'}m</div>
                  </div>
                </label>`).join('')}
            </div>`
          : '';

        return `
          <div class="call ${stripe} ${c.urgent ? 'is-urgent' : ''}">
            <div class="call-top">
              <span class="call-from">${esc(c.from)}</span>
              <span class="call-id">#${esc(shortId(c.id))}</span>
              <span class="badge">${esc(String(c.lang || '').slice(0, 2).toUpperCase())}</span>
              <span class="badge" title="${c.channel === 'web' ? 'Caller app' : 'Phone call'}">${c.channel === 'web' ? '📱 App' : '☎ Phone'}</span>
              ${c.urgent ? '<span class="badge badge-urgent">URGENT</span>' : ''}
              <span class="badge ${cls}" style="margin-left:auto">${label}</span>
            </div>
            <div class="call-quote">“${esc(last)}”</div>
            ${c.partial && c.status === 'active' ? `<div class="call-live" aria-live="polite"><span class="live-dot"></span>${esc(c.partial)}</div>` : ''}
            ${c.phoneLocation ? `<div class="call-sub">📍 Caller GPS shared (±${esc(c.phoneLocation.accuracy ?? '?')} m): used to rank candidates</div>` : ''}
            ${clueSummary(c.parsed, c.route) ? `<div class="call-sub">${esc(clueSummary(c.parsed, c.route))}</div>` : ''}
            ${c.route?.corridor ? `<div class="call-sub">🛣 ${esc(c.route.corridor.name)}${c.route.mode === 'named' || c.route.mode === 'both' ? ` · place: “${esc(c.route.placeQuery)}”` : ''}</div>` : ''}
            ${c.clarification?.question && c.step === 'clarify' ? `<div class="call-ask">Asking: ${esc(c.clarification.question)}</div>` : ''}
            ${c.status === 'dispatcher_confirmed' && c.confirmed
              ? `<div class="call-note ok">✓ ${esc(c.confirmed.name)} · ±${c.confirmed.radiusMeters ?? '?'}m</div>` : ''}
            ${c.insufficientEvidence && !c.candidates?.length ? '<div class="call-note warn">No roadside landmark matched yet.</div>' : ''}
            ${c.status === 'needs_dispatcher' ? '<div class="call-note warn">Automatic questions stopped. Speak to the caller.</div>' : ''}
            ${!c.route?.corridor && c.status !== 'dispatcher_confirmed' && (c.route?.placeQuery || c.status === 'needs_dispatcher') && !(c.candidates || []).some((x) => x.corridorId || x.relevanceClass !== 'geocoded')
              ? `<div class="call-note">Not on any loaded road. <a href="/admin?from=${encodeURIComponent(c.route?.placeQuery || '')}" target="_blank" rel="noopener">➕ Add this road</a></div>` : ''}
            ${picker}
            ${isExpanded ? `<div class="transcript">${c.transcript.map((t) => `<div><b>${esc(t.who)}:</b> ${esc(t.text)}</div>`).join('')}</div>` : ''}
            ${callError ? `<div class="call-note err" role="alert">${esc(callError)}</div>` : ''}
            <div class="call-actions">
              <button type="button" class="btn btn-sm btn-ghost live-call-toggle" data-call-id="${esc(c.id)}">${isExpanded ? 'Hide' : 'Transcript'}</button>
              <button type="button" class="btn btn-sm live-call-load" data-i="${i}" ${c.parsed ? '' : 'disabled'}>Open</button>
              ${canPick
                ? `<button type="button" class="btn btn-sm btn-primary live-call-dispatch-confirm" data-i="${i}" ${selectedId ? '' : 'disabled'} title="Select a candidate first">Confirm</button>`
                : ''}
            </div>
          </div>`;
      })
      .join('');

    listEl.querySelectorAll('.live-call-toggle').forEach((btn) =>
      btn.addEventListener('click', () => {
        const id = btn.dataset.callId;
        if (expandedCalls.has(id)) expandedCalls.delete(id);
        else expandedCalls.add(id);
        render();
      })
    );

    listEl.querySelectorAll('.pick-opt input[type="radio"]').forEach((radio) =>
      radio.addEventListener('change', () => {
        selectedByCall.set(radio.dataset.callId, radio.value);
        errorByCall.delete(radio.dataset.callId);
        render();
      })
    );

    listEl.querySelectorAll('.live-call-load').forEach((btn) =>
      btn.addEventListener('click', () => {
        const call = latest[Number(btn.dataset.i)];
        if (call) onLoadCall?.(call, selectedByCall.get(call.id) || null);
      })
    );

    listEl.querySelectorAll('.live-call-dispatch-confirm').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const call = latest[Number(btn.dataset.i)];
        const candidateId = call ? selectedByCall.get(call.id) : null;
        if (!call || !candidateId) {
          if (call) {
            errorByCall.set(call.id, 'Select a candidate before confirming.');
            render();
          }
          return;
        }
        btn.disabled = true;
        errorByCall.delete(call.id);
        try {
          const res = await fetch(`/telephony/dispatcher-confirm/${encodeURIComponent(call.id)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ candidateId }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            errorByCall.set(call.id, body?.error || `Confirmation failed (HTTP ${res.status}).`);
            render();
            return;
          }
          await poll();
          const updated = latest.find((x) => x.id === call.id) || { ...call, status: 'dispatcher_confirmed', confirmed: body.confirmed };
          onCallConfirmed?.(updated);
        } catch (_e) {
          errorByCall.set(call.id, 'Network error while confirming. Please retry.');
          render();
        }
      });
    });
  }

  async function poll() {
    try {
      const res = await fetch('/api/live-calls');
      const data = await res.json();
      latest = data.calls || [];
      const sig = JSON.stringify(latest.map((c) => [c.id, c.updatedAt, c.status, c.transcript?.length, c.confirmedAt, c.partial]));
      if (sig !== lastSig) {
        lastSig = sig;
        render();
      }
    } catch (_e) {
      // server briefly unreachable — keep last view
    }
  }

  render();
  poll();
  // Push from the server; poll every 15 s only as a fallback.
  let pollTimer = null;
  const pollSoon = () => { clearTimeout(pollTimer); pollTimer = setTimeout(poll, 120); };
  realtime?.on('call:update', pollSoon);
  realtime?.on('connect', poll);
  window.setInterval(poll, realtime ? 15000 : 2000);
}
