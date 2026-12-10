/**
 * Operational analytics, computed on demand from calls, jobs and the audit log.
 *
 * Answers the questions a control-room lead (and a judge) asks:
 *   - how many calls, on which channel / language / road?
 *   - how often does Thikana pin the location by voice, and how often does a human take over?
 *   - how long from "hello" to a location, to dispatcher confirmation, to an ambulance on the way?
 *
 * All durations are in seconds. Medians and p90s, never means (one stuck call would distort a mean).
 */
import { listAudit } from './events.js';
import { listAllCalls } from './telephony.js';
import { listAllJobs } from './dispatch.js';
import { getCorridor } from './corridors.js';

const LOCATED = new Set(['pending_dispatcher', 'dispatcher_confirmed']);

function quantile(values, q) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const i = (v.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return Number((v[lo] + (v[hi] - v[lo]) * (i - lo)).toFixed(1));
}

const timing = (values) => ({ n: values.filter(Number.isFinite).length, median: quantile(values, 0.5), p90: quantile(values, 0.9) });

function countBy(list, key) {
  const out = {};
  for (const x of list) {
    const k = typeof key === 'function' ? key(x) : x[key];
    if (k == null || k === '') continue;
    out[k] = (out[k] || 0) + 1;
  }
  return Object.entries(out).map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n);
}

const secs = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / 1000 : null);

/**
 * @param {{ since?: number, now?: number }} opts  since = epoch ms (default: last 24 h)
 */
export function computeAnalytics({ since = null, now = Date.now() } = {}) {
  const from = Number.isFinite(since) ? since : now - 24 * 3600 * 1000;
  const calls = listAllCalls().filter((c) => c.startedAt >= from);
  const callIds = new Set(calls.map((c) => c.id));
  const jobs = listAllJobs().filter((j) => j.createdAt >= from);
  const events = listAudit({ limit: 100000 }).filter((e) => e.at >= from);

  // First time each call reached a "location captured" state (caller acknowledged the read-back).
  const locatedAt = {};
  for (const e of [...events].reverse()) {
    if (e.type === 'call.status' && LOCATED.has(e.data?.to) && !locatedAt[e.entityId]) locatedAt[e.entityId] = e.at;
  }

  const finished = calls.filter((c) => c.status !== 'active');
  const byVoice = finished.filter((c) => LOCATED.has(c.status) || c.confirmed);
  const human = finished.filter((c) => c.status === 'needs_dispatcher');
  const dropped = finished.filter((c) => c.status === 'dropped');
  const clarifications = calls.map((c) => (c.clarificationHistory || []).length);

  const jobByCall = {};
  for (const j of jobs) if (j.callId && (!jobByCall[j.callId] || j.createdAt < jobByCall[j.callId].createdAt)) jobByCall[j.callId] = j;
  const at = (j, s) => j.history?.find((h) => h.status === s)?.at;

  const rate = (a, b) => (b ? Number((a / b).toFixed(3)) : null);

  // Calls per hour across the window (max 48 buckets).
  const hours = Math.min(48, Math.max(1, Math.round((now - from) / 3600000)));
  const start = now - hours * 3600000;
  const perHour = Array.from({ length: hours }, (_, i) => ({ at: start + i * 3600000, n: 0 }));
  for (const c of calls) {
    const i = Math.floor((c.startedAt - start) / 3600000);
    if (i >= 0 && i < hours) perHour[i].n += 1;
  }

  return {
    window: { from, to: now },
    calls: {
      total: calls.length,
      active: calls.length - finished.length,
      urgent: calls.filter((c) => c.urgent).length,
      byChannel: countBy(calls, (c) => c.channel || 'phone'),
      byLanguage: countBy(calls, 'lang'),
      byStatus: countBy(calls, 'status'),
      byCorridor: countBy(calls, (c) => (c.corridorId ? getCorridor(c.corridorId)?.road?.name || c.corridorId : 'not detected')),
      byRouteMethod: countBy(calls, (c) => c.route?.method || (c.route ? 'none' : null)),
      withGps: calls.filter((c) => c.phoneLocation).length,
      perHour,
    },
    outcomes: {
      finished: finished.length,
      locatedByVoice: byVoice.length,
      handedToHuman: human.length,
      dropped: dropped.length,
      voiceLocateRate: rate(byVoice.length, finished.length),
      humanTakeoverRate: rate(human.length, finished.length),
      avgTurns: calls.length ? Number((calls.reduce((s, c) => s + (c.turns || 0), 0) / calls.length).toFixed(2)) : null,
      avgClarifyingQuestions: calls.length ? Number((clarifications.reduce((s, n) => s + n, 0) / calls.length).toFixed(2)) : null,
      clarifyingQuestionsAsked: countBy(calls.flatMap((c) => c.clarificationHistory || []), (h) => h.id || h.questionId || h.clarificationId),
      confirmedLandmarkTypes: countBy(calls.filter((c) => c.confirmed), (c) => c.confirmed.type),
    },
    timings: {
      callToLocation: timing(calls.map((c) => secs(c.startedAt, locatedAt[c.id]))),
      callToConfirm: timing(calls.map((c) => secs(c.startedAt, c.confirmedAt))),
      callToDispatch: timing(calls.map((c) => secs(c.startedAt, jobByCall[c.id]?.createdAt))),
      dispatchToAccept: timing(jobs.map((j) => secs(j.createdAt, at(j, 'accepted')))),
      dispatchToArrive: timing(jobs.map((j) => secs(j.createdAt, at(j, 'arrived')))),
    },
    jobs: {
      total: jobs.length,
      fromCalls: jobs.filter((j) => j.callId && callIds.has(j.callId)).length,
      byStatus: countBy(jobs, 'status'),
      byUnit: countBy(jobs, 'unitLabel'),
    },
    handoffs: events.filter((e) => e.type === 'handoff.sent').length,
  };
}
