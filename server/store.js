/**
 * Persistence for calls, jobs, custom pins and the audit log.
 *
 *   No DATABASE_URL  → memory only (tests, quick local runs; state resets on restart).
 *   DATABASE_URL set → Postgres. Migrations run at startup, saved state is restored into
 *                      the in-memory domain modules, and every change is written through.
 *
 * The domain modules stay synchronous and fast: they emit on the event bus, and this
 * module saves asynchronously. Repeated updates to one call/job within a tick are
 * coalesced into a single write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bus, hydrateAudit } from './events.js';
import { hydrateCalls } from './telephony.js';
import { hydrateJobs, hydrateUnits } from './dispatch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'db', 'migrations');

let pool = null;
let mode = 'memory';
let lastError = null;
const pending = new Map(); // key -> latest object to write
let flushScheduled = false;
let flushing = Promise.resolve();

export function storeStatus() {
  return { mode, ok: !lastError, error: lastError };
}

async function migrate(client) {
  await client.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())'
  );
  const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
      await client.query('COMMIT');
      console.log(`[thikana-store] applied migration ${f}`);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  }
}

const ts = (ms) => new Date(Number(ms) || Date.now());

async function writeOne(kind, obj) {
  if (kind === 'call') {
    await pool.query(
      `INSERT INTO calls (id, status, urgent, data, started_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET status=$2, urgent=$3, data=$4, updated_at=$6`,
      [obj.id, obj.status, Boolean(obj.urgent), obj, ts(obj.startedAt), ts(obj.updatedAt)]
    );
  } else if (kind === 'unit') {
    await pool.query(
      `INSERT INTO ambulances (ambulance_id, label, latitude, longitude, status, vehicle_type, last_updated)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (ambulance_id) DO UPDATE SET status=$5, latitude=COALESCE($3, ambulances.latitude),
         longitude=COALESCE($4, ambulances.longitude), last_updated=now()`,
      [obj.id, obj.label || obj.id, obj.lat ?? null, obj.lon ?? null, obj.status || 'available', obj.vehicleType || 'BLS']
    );
  } else if (kind === 'job') {
    await pool.query(
      `INSERT INTO jobs (id, unit_id, call_id, status, data, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET status=$4, data=$5, updated_at=$7`,
      [obj.id, obj.unitId, obj.callId, obj.status, obj, ts(obj.createdAt), ts(obj.updatedAt)]
    );
  } else if (kind === 'landmark') {
    await pool.query(
      'INSERT INTO custom_landmarks (id, data) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET data=$2',
      [obj.id, obj]
    );
  } else if (kind === 'audit') {
    await pool.query(
      `INSERT INTO events (id, at, type, entity, entity_id, actor, data)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
      [obj.id, ts(obj.at), obj.type, obj.entity, obj.entityId, obj.actor, obj.data]
    );
  }
}

function enqueue(kind, obj) {
  if (mode !== 'postgres' || !obj) return;
  const key = kind === 'audit' ? `audit:${obj.id}` : `${kind}:${obj.id}`;
  // Snapshot now: later in-memory mutation must not change what this write saves.
  pending.set(key, { kind, obj: JSON.parse(JSON.stringify(obj)) });
  if (flushScheduled) return;
  flushScheduled = true;
  setImmediate(() => {
    flushScheduled = false;
    const batch = [...pending.values()];
    pending.clear();
    flushing = flushing.then(async () => {
      for (const { kind: k, obj: o } of batch) {
        try {
          await writeOne(k, o);
          lastError = null;
        } catch (e) {
          lastError = e.message;
          console.error(`[thikana-store] failed to save ${k} ${o.id}: ${e.message}`);
        }
      }
    });
  });
}

/** Demo reset: deletes saved calls and jobs (events stay: they are append-only). */
export async function clearStoredOperations() {
  if (mode !== 'postgres') return;
  pending.clear();
  await flushing;
  await pool.query('DELETE FROM jobs');
  await pool.query('DELETE FROM ambulances');
  await pool.query('DELETE FROM calls');
}

/** Waits until every queued write has been attempted (used by tests and shutdown). */
export async function flushStore() {
  while (flushScheduled || pending.size) await new Promise((r) => setImmediate(r));
  await flushing;
}

/**
 * Connects, migrates and restores saved state. Safe to call once at startup.
 * @param {{ databaseUrl?: string, dataset?: object }} opts
 */
export async function initStore({ databaseUrl = process.env.DATABASE_URL, dataset = null } = {}) {
  if (!databaseUrl) {
    mode = 'memory';
    console.log('[thikana-store] DATABASE_URL not set; state is in memory and resets on restart');
    return storeStatus();
  }
  const { default: pg } = await import('pg');
  pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  pool.on('error', (e) => { lastError = e.message; });

  // Postgres may still be starting (docker compose): retry briefly.
  let client;
  for (let attempt = 1; ; attempt += 1) {
    try {
      client = await pool.connect();
      break;
    } catch (e) {
      if (attempt >= 15) throw new Error(`could not connect to Postgres: ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    await migrate(client);
  } finally {
    client.release();
  }

  const q = (sql) => pool.query(sql).then((r) => r.rows);
  const [callRows, jobRows, lmRows, eventRows, unitRows] = await Promise.all([
    q('SELECT data FROM calls ORDER BY updated_at DESC LIMIT 500'),
    q('SELECT data FROM jobs ORDER BY created_at DESC LIMIT 500'),
    q('SELECT data FROM custom_landmarks ORDER BY created_at'),
    q(`SELECT id, (extract(epoch from at)*1000)::bigint AS at, type, entity, entity_id AS "entityId", actor, data
       FROM (SELECT * FROM events ORDER BY id DESC LIMIT 2000) e ORDER BY id`),
    q('SELECT ambulance_id AS id, status FROM ambulances'),
  ]);
  hydrateUnits(unitRows);
  hydrateCalls(callRows.map((r) => r.data));
  hydrateJobs(jobRows.map((r) => r.data));
  hydrateAudit(eventRows.map((e) => ({ ...e, id: Number(e.id), at: Number(e.at) })));
  if (dataset) dataset.customLandmarks = lmRows.map((r) => r.data);

  mode = 'postgres';
  console.log(
    `[thikana-store] Postgres ready: restored ${callRows.length} calls, ${jobRows.length} jobs, ${lmRows.length} custom pins, ${eventRows.length} audit events`
  );
  return storeStatus();
}

// Write-through subscriptions (no-ops in memory mode).
bus.on('call', (c) => enqueue('call', c));
bus.on('job', (j) => enqueue('job', j));
bus.on('unit', (u) => enqueue('unit', { id: u.id, label: u.label, status: u.status, vehicleType: u.vehicleType, lat: u.baseLat, lon: u.baseLon }));
bus.on('audit', (e) => enqueue('audit', e));
bus.on('customLandmark', (l) => enqueue('landmark', l));

export async function closeStore() {
  await flushStore();
  if (pool) await pool.end();
  pool = null;
  mode = 'memory';
}
