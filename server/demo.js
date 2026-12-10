/**
 * Demo controls (Phase 8): one click to a clean console, one click to a realistic busy one.
 *
 *   resetDemo()      clears calls, jobs, handoffs and ambulance positions (memory + Postgres).
 *                    The audit log is append-only by design and is kept; the reset is recorded in it.
 *   loadScenario()   plays three scripted callers through the real call flow:
 *                    Hindi on the Hyderabad flyover (ready for the dispatcher), Telugu mid-question,
 *                    English near Silk Board, Bengaluru (named place).
 * Every open screen reloads on 'demo:reset' (see realtime.js / session.js).
 */
import { audit, bus } from './events.js';
import { resetCalls, newCall, handleTurn, getCall } from './telephony.js';
import { resetDispatch } from './dispatch.js';
import { resetHandoffs } from './handoff.js';
import { resetTracking } from './tracking.js';
import { clearStoredOperations } from './store.js';

export async function resetDemo(actor = 'dispatcher') {
  resetCalls();
  resetDispatch();
  resetHandoffs();
  resetTracking();
  await clearStoredOperations();
  audit('demo.reset', { entity: 'system', actor });
  bus.emit('demoReset');
}

const SCENARIO = [
  { from: '+91 98480 11223', lang: 'hi-IN', say: ['Hyderabad side doosre petrol pump ke paas accident hua hai, khoon nikal raha hai'], finish: true },
  { from: '+91 99630 44556', lang: 'te-IN', say: ['Shamshabad side rendava petrol bunk daggara'], finish: false },
  { from: '+91 97400 77889', lang: 'en-IN', say: ['bike fell near Silk Board signal, please hurry'], finish: true },
];

/** Answers a call the way a cooperative caller would until it reaches the dispatcher. */
async function talk(call, first, dataset, finish) {
  await handleTurn(call, first, dataset);
  for (let i = 0; finish && i < 6 && call.status === 'active'; i += 1) {
    const c = call.step === 'clarify' ? call.clarification : null;
    const answer = c?.options?.[0] || (call.lang === 'te-IN' ? 'avunu' : call.lang === 'hi-IN' ? 'haan' : 'yes');
    await handleTurn(call, answer, dataset);
  }
}

export async function loadScenario(dataset, actor = 'dispatcher') {
  const ids = [];
  for (const [i, s] of SCENARIO.entries()) {
    const id = `DEMO-${Date.now().toString(36)}-${i + 1}`;
    const call = newCall(id, s.from, { channel: 'phone', lang: s.lang });
    await talk(call, s.say[0], dataset, s.finish);
    ids.push(id);
  }
  audit('demo.scenario', { entity: 'system', actor, data: { calls: ids.length } });
  return ids.map((id) => {
    const c = getCall(id);
    return { id, lang: c.lang, status: c.status, step: c.step };
  });
}
