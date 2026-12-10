/**
 * In-process event bus + append-only audit log.
 *
 *   bus.emit('call', call)   — a call changed (telephony.js)
 *   bus.emit('job', job)     — a dispatch job changed (dispatch.js)
 *   bus.emit('audit', event) — an audit event was recorded
 *
 * Realtime (Socket.IO) and the persistence store both subscribe to this bus, so the
 * domain modules never know how their changes are delivered or saved.
 * Audit events are never edited or deleted; the in-memory list is capped and the
 * full history lives in Postgres when DATABASE_URL is set.
 */
import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(50);

const MAX_IN_MEMORY = 2000;
const auditLog = [];
let auditSeq = 0;

/**
 * Records an audit event.
 * @param {string} type    e.g. 'call.status', 'call.confirmed', 'job.created'
 * @param {object} detail  { entity, entityId, actor, data }
 */
export function audit(type, { entity = null, entityId = null, actor = 'system', data = {} } = {}) {
  auditSeq += 1;
  const event = Object.freeze({
    id: auditSeq,
    at: Date.now(),
    type,
    entity,
    entityId: entityId == null ? null : String(entityId),
    actor: String(actor || 'system').slice(0, 80),
    data: JSON.parse(JSON.stringify(data ?? {})),
  });
  auditLog.push(event);
  if (auditLog.length > MAX_IN_MEMORY) auditLog.shift();
  bus.emit('audit', event);
  return event;
}

/** Returns audit events, newest first, optionally filtered by entity id. */
export function listAudit({ entityId = null, limit = 200 } = {}) {
  const list = entityId ? auditLog.filter((e) => e.entityId === String(entityId)) : auditLog;
  return list.slice(-Math.max(1, Math.min(limit, MAX_IN_MEMORY))).reverse();
}

/** Restores audit events loaded from the store at startup (oldest first). */
export function hydrateAudit(events = []) {
  auditLog.length = 0;
  for (const e of events.slice(-MAX_IN_MEMORY)) auditLog.push(Object.freeze(e));
  auditSeq = events.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0);
}

export function resetAudit() {
  auditLog.length = 0;
  auditSeq = 0;
}
