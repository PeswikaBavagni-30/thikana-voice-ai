/**
 * Analytics (/analytics): how Thikana is performing, plus the real-audio evaluation.
 *  - headline tiles: calls, located by voice, human takeover, time to location / dispatch / arrival
 *  - breakdowns: language, road, channel, outcome, clarifying questions, calls per hour
 *  - real-audio eval: record test phrases with a real mic, run them through Whisper / Bhashini,
 *    and see whether the location still comes out right
 * Refreshes live when calls or jobs change (audit events over Socket.IO).
 */
import { connectRealtime, currentUser, ensureLogin, logout } from './session.js';
import { toWav16k } from './voice/voiceEngine.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const dur = (s) => (s == null ? '–' : s < 1 ? '<1 s' : s < 90 ? `${Math.round(s)} s` : `${(s / 60).toFixed(1)} min`);
const LANGS = { 'hi-IN': 'Hindi', 'te-IN': 'Telugu', 'ta-IN': 'Tamil', 'kn-IN': 'Kannada', 'ml-IN': 'Malayalam', 'mr-IN': 'Marathi', 'bn-IN': 'Bengali', 'gu-IN': 'Gujarati', 'pa-IN': 'Punjabi', 'or-IN': 'Odia', 'en-IN': 'English' };
const STATUS = { active: 'In progress', pending_dispatcher: 'Awaiting dispatcher', dispatcher_confirmed: 'Confirmed', needs_dispatcher: 'Handed to human', dropped: 'Dropped' };
const QUESTIONS = { direction: 'Which direction?', which_corridor: 'Which road?', ordinal: 'Which one (1st/2nd)?', extra_landmark: 'Another landmark?', nearby_landmark: 'School or hospital nearby?', specific_landmark: 'Which one by name?', side: 'Which side of the road?', same_place: 'Is it where you are?', caller_side: 'Your side or opposite?', travel_direction: 'Which way is traffic going?', incident_relation: 'Before / after the landmark?', more_landmark: 'Another landmark?', road_side: 'Which side of the road?' };

/** One-series horizontal bar list; every bar shows its value on hover and as text. */
function bars(title, rows, { label = (k) => k, empty = 'No data yet' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  const total = rows.reduce((s, r) => s + r.n, 0);
  return `<section class="an-card"><h3>${esc(title)}</h3>${rows.length ? `<div class="an-bars" role="table" aria-label="${esc(title)}">${rows.slice(0, 8).map((r) => `
    <div class="an-bar" role="row" title="${esc(label(r.key))}: ${r.n} (${Math.round((100 * r.n) / total)}%)">
      <span class="an-bar-k" role="cell">${esc(label(r.key))}</span>
      <span class="an-bar-track"><span class="an-bar-fill" style="width:${(100 * r.n) / max}%"></span></span>
      <span class="an-bar-v" role="cell">${r.n}</span>
    </div>`).join('')}</div>` : `<p class="an-empty">${esc(empty)}</p>`}</section>`;
}

function columns(perHour) {
  const max = Math.max(1, ...perHour.map((h) => h.n));
  const hh = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `<section class="an-card an-wide"><h3>Calls per hour</h3>
    <div class="an-cols">${perHour.map((h) => `<span class="an-col" title="${hh(h.at)}: ${h.n} call${h.n === 1 ? '' : 's'}"><span style="height:${(100 * h.n) / max}%"></span></span>`).join('')}</div>
    <div class="an-axis"><span>${perHour[0] ? hh(perHour[0].at) : ''}</span><span>now</span></div></section>`;
}

function tile(label, value, sub = '') {
  return `<div class="an-tile"><div class="an-tile-v">${value}</div><div class="an-tile-k">${esc(label)}</div>${sub ? `<div class="an-tile-s">${sub}</div>` : ''}</div>`;
}

export async function renderAnalytics(root) {
  document.body.classList.add('admin-body', 'an-body');
  document.documentElement.dataset.theme = localStorage.getItem('thikana.theme') || 'navy';
  document.title = 'Thikana · Analytics';
  await ensureLogin({ role: 'dispatcher', title: 'Thikana Analytics' });
  const user = currentUser();
  let hours = 24;

  root.innerHTML = `
    <div class="adm an">
      <header class="adm-head">
        <div class="brand-mark">T</div>
        <div><h1>Analytics</h1><div class="adm-sub">Live from calls, jobs and the audit log</div></div>
        <select id="an-window" class="an-select" aria-label="Time window">
          <option value="1">Last hour</option><option value="24" selected>Last 24 hours</option><option value="168">Last 7 days</option>
        </select>
        <a class="adm-link" href="/console">← Dispatcher</a>
        ${user ? '<button id="an-logout" class="adm-link" type="button">Log out</button>' : ''}
      </header>
      <div id="an-tiles" class="an-tiles"></div>
      <div id="an-grid" class="an-grid"></div>
      <section class="an-card an-wide" id="an-timings"></section>
      <section class="an-card an-wide an-eval">
        <div class="adm-row"><h2>Real-audio evaluation</h2><span id="an-prov" class="adm-sub"></span></div>
        <p class="adm-sub">Read a phrase into the mic. Thikana transcribes it with each speech provider separately and checks whether the
          location still comes out right, compared with the same phrase typed. This measures real voices, not synthetic text.</p>
        <div class="an-rec">
          <label>Phrase<select id="an-case"></select></label>
          <label>or your own words<input id="an-text" placeholder="e.g. Silk Board ke paas accident" /></label>
          <label>Language<select id="an-lang">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
          <button id="an-rec-btn" class="btn btn-primary" type="button">● Record</button>
          <span id="an-rec-msg" class="adm-sub" role="status"></span>
        </div>
        <div id="an-clips" class="an-clips"></div>
        <div class="adm-row"><button id="an-run" class="btn" type="button">Run evaluation</button><span id="an-run-msg" class="adm-sub" role="status"></span></div>
        <div id="an-report"></div>
      </section>
    </div>`;
  root.querySelector('#an-logout')?.addEventListener('click', logout);
  const $ = (s) => root.querySelector(s);

  async function loadStats() {
    const a = await fetch(`/api/analytics?hours=${hours}`).then((r) => r.json()).catch(() => null);
    if (!a?.calls) return;
    const t = a.timings;
    $('#an-tiles').innerHTML = [
      tile('Calls', a.calls.total, `${a.calls.active} in progress · ${a.calls.urgent} urgent`),
      tile('Located by voice', pct(a.outcomes.voiceLocateRate), `${a.outcomes.locatedByVoice} of ${a.outcomes.finished} finished calls`),
      tile('Handed to a human', pct(a.outcomes.humanTakeoverRate), `${a.outcomes.handedToHuman} calls`),
      tile('Call → location', dur(t.callToLocation.median), `median · p90 ${dur(t.callToLocation.p90)}`),
      tile('Call → ambulance assigned', dur(t.callToDispatch.median), `median · p90 ${dur(t.callToDispatch.p90)}`),
      tile('Assigned → arrived', dur(t.dispatchToArrive.median), `median · ${t.dispatchToArrive.n} trips`),
    ].join('');
    $('#an-grid').innerHTML = [
      bars('Language', a.calls.byLanguage, { label: (k) => LANGS[k] || k }),
      bars('Road', a.calls.byCorridor),
      bars('Outcome', a.calls.byStatus, { label: (k) => STATUS[k] || k }),
      bars('Channel', a.calls.byChannel, { label: (k) => ({ web: 'Caller app', phone: 'Phone line' })[k] || k }),
      bars('Clarifying questions asked', a.outcomes.clarifyingQuestionsAsked, { label: (k) => QUESTIONS[k] || k, empty: 'None: every call settled first time' }),
      bars('Confirmed landmark type', a.outcomes.confirmedLandmarkTypes, { label: (k) => k.replace(/_/g, ' ') }),
      columns(a.calls.perHour),
    ].join('');
    const row = (k, x) => `<tr><td>${esc(k)}</td><td>${dur(x.median)}</td><td>${dur(x.p90)}</td><td>${x.n}</td></tr>`;
    $('#an-timings').innerHTML = `<h3>Response times</h3><table class="an-table">
      <thead><tr><th>Step</th><th>Median</th><th>p90</th><th>Calls</th></tr></thead><tbody>
      ${row('Call start → location captured', t.callToLocation)}${row('Call start → dispatcher confirmed', t.callToConfirm)}
      ${row('Call start → ambulance assigned', t.callToDispatch)}${row('Assigned → driver accepted', t.dispatchToAccept)}
      ${row('Assigned → arrived', t.dispatchToArrive)}</tbody></table>
      <p class="adm-sub">${a.jobs.total} jobs · ${a.handoffs} ERSS handoffs · avg ${a.outcomes.avgTurns ?? '–'} caller turns and ${a.outcomes.avgClarifyingQuestions ?? '–'} clarifying questions per call.</p>`;
  }

  // ---------- real-audio eval ----------
  let cases = [];
  async function loadEval() {
    const d = await fetch('/api/eval/audio').then((r) => r.json()).catch(() => ({}));
    cases = d.cases || [];
    $('#an-prov').textContent = d.providers?.length ? `Speech providers: ${d.providers.join(', ')}` : 'No speech key set: recordings are saved, add WHISPER_API_KEY / BHASHINI_* to .env to run';
    $('#an-run').disabled = !d.providers?.length || !d.recordings?.length;
    const sel = $('#an-case');
    if (!sel.options.length) {
      sel.innerHTML = `<option value="">— pick a test phrase —</option>${cases.map((c, i) => `<option value="${i}">${esc(LANGS[c.lang] || c.lang)}: ${esc(c.text)}</option>`).join('')}`;
    }
    $('#an-clips').innerHTML = (d.recordings || []).length
      ? `<table class="an-table"><thead><tr><th>Said</th><th>Language</th><th>Clip</th><th></th></tr></thead><tbody>${d.recordings.slice().reverse().map((r) => `
        <tr><td>${esc(r.text)}${r.expect ? '' : ' <span class="adm-sub">(no expected answer)</span>'}</td><td>${esc(LANGS[r.lang] || r.lang)}</td>
        <td>${esc(Math.round(r.bytes / 32000 * 10) / 10)} s</td><td><button class="btn btn-sm" data-del="${esc(r.id)}" type="button">Delete</button></td></tr>`).join('')}</tbody></table>`
      : '<p class="an-empty">No recordings yet.</p>';
    $('#an-clips').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      await fetch(`/api/eval/recordings/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' });
      loadEval();
    }));
    renderReport(d.report);
  }

  function renderReport(r) {
    if (!r) { $('#an-report').innerHTML = ''; return; }
    const prov = Object.entries(r.byProvider);
    $('#an-report').innerHTML = `
      <h3>Last run · ${esc(new Date(r.ranAt).toLocaleString())} · ${r.clips} recordings</h3>
      <table class="an-table"><thead><tr><th>Provider</th><th>Location right</th><th>Typed text</th><th>Same pin as typed</th><th>WER</th><th>CER</th><th>Median latency</th><th>Failed</th></tr></thead><tbody>
      ${prov.map(([p, s]) => `<tr><td><b>${esc(p)}</b></td><td>${pct(s.parseOk)}</td><td>${pct(s.parseOkTyped)}</td><td>${pct(s.samePinAsTyped)}</td>
        <td>${pct(s.wer)}${s.werComparable < s.clips ? ` <span class="adm-sub">(${s.werComparable} clips)</span>` : ''}</td><td>${pct(s.cer)}</td>
        <td>${s.latencyMedianMs == null ? '–' : `${(s.latencyMedianMs / 1000).toFixed(1)} s`}</td><td>${s.failed}</td></tr>`).join('')}
      </tbody></table>
      <p class="adm-sub">"Location right" = landmark types, ordinal, direction and urgency all match the label. "Typed text" is the same phrase typed: the gap is what speech recognition costs.
        WER/CER only count clips whose transcript uses the same script as the reference.</p>
      <details><summary>Every clip</summary><table class="an-table"><thead><tr><th>Provider</th><th>Said</th><th>Heard</th><th>Pin</th><th></th></tr></thead><tbody>
      ${r.rows.map((x) => `<tr><td>${esc(x.provider)}</td><td>${esc(x.reference)}</td><td>${esc(x.transcript || `error: ${x.error}`)}</td>
        <td>${esc(x.topPin?.name || '–')}</td><td>${x.score ? (x.score.ok ? '✓' : '✗') : ''}</td></tr>`).join('')}
      </tbody></table></details>`;
  }

  $('#an-case').addEventListener('change', (e) => {
    const c = cases[Number(e.target.value)];
    if (c) { $('#an-lang').value = c.lang; $('#an-text').value = ''; }
  });

  let rec = null;
  $('#an-rec-btn').addEventListener('click', async () => {
    const btn = $('#an-rec-btn');
    const msg = $('#an-rec-msg');
    if (rec) { rec.stop(); return; }
    const caseId = $('#an-case').value;
    const text = $('#an-text').value.trim();
    if (!caseId && !text) { msg.textContent = 'Pick a phrase or type what you will say.'; return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      msg.textContent = 'Microphone blocked. Allow it in the browser (needs localhost or HTTPS).';
      return;
    }
    const chunks = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      rec = null;
      btn.textContent = '● Record';
      btn.classList.remove('is-rec');
      msg.textContent = 'Saving…';
      const wav = await toWav16k(new Blob(chunks, { type: chunks[0]?.type || 'audio/webm' }));
      const q = new URLSearchParams(caseId && !text ? { caseId } : { text, lang: $('#an-lang').value });
      const res = await fetch(`/api/eval/recordings?${q}`, { method: 'POST', headers: { 'Content-Type': wav.type || 'audio/wav' }, body: wav });
      const d = await res.json().catch(() => ({}));
      msg.textContent = res.ok ? 'Saved.' : d.error || 'Could not save.';
      loadEval();
    };
    rec.start();
    btn.textContent = '■ Stop';
    btn.classList.add('is-rec');
    msg.textContent = 'Recording… read the phrase, then press Stop.';
  });

  $('#an-run').addEventListener('click', async () => {
    const msg = $('#an-run-msg');
    $('#an-run').disabled = true;
    msg.textContent = 'Transcribing every clip with each provider…';
    const res = await fetch('/api/eval/audio/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = await res.json().catch(() => ({}));
    msg.textContent = res.ok ? '' : d.error || 'Evaluation failed.';
    $('#an-run').disabled = false;
    if (res.ok) renderReport(d.report);
  });

  $('#an-window').addEventListener('change', (e) => { hours = Number(e.target.value); loadStats(); });

  let timer = null;
  const socket = connectRealtime({ role: 'dispatcher' });
  socket.on('audit', () => { clearTimeout(timer); timer = setTimeout(loadStats, 800); });
  loadStats();
  loadEval();
}
