import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadDataset } from './dataLoader.js';
import { createDataHandler } from './routes/data.js';
import { createHealthHandler } from './routes/health.js';
import {
  createClarifyHandler,
  createCustomLandmarkHandler,
  createParseHandler,
  createResolveHandler,
} from './routes/nlp.js';
import { createTranscribeHandler } from './stt.js';
import { registerTelephonyRoutes } from './telephony.js';
import { registerDispatchRoutes, UNITS } from './dispatch.js';
import { computeAnalytics } from './analytics.js';
import { loadScenario, resetDemo } from './demo.js';
import { createTileHandler, tileCacheStatus } from './tiles.js';
import { configureNumber, phoneStatus, ringPhone } from './phoneLine.js';
import { configuredProviders, deleteRecording, readManifest, readReport, runAudioEval, saveRecording } from './audioEval.js';
import { attachUser, authEnabled, registerAuthRoutes, requireRole } from './auth.js';
import { audit, listAudit } from './events.js';
import { attachRealtime, realtimeStatus } from './realtime.js';
import { closeStore, initStore, storeStatus } from './store.js';
import { registerCallerRoutes } from './caller.js';
import { registerPhoneMicRoutes } from './phoneMic.js';
import { createTtsHandler, getTtsProvider } from './tts.js';
import { applyProviderDefaults, providerSummary } from './providers.js';
import { applyProductionDefaults, checkProductionConfig, isProduction } from './production.js';

// GROQ_API_KEY / MAPTILER_KEY shortcuts (free accounts); explicit settings still win.
applyProviderDefaults();
// Production (NODE_ENV=production or Render): logins on, local geocoder, public URL.
applyProductionDefaults();

// Errors that would otherwise be lost: log them with a clear prefix (Render shows these logs).
process.on('unhandledRejection', (e) => console.error('[thikana-error] unhandled promise rejection:', e?.stack || e));
process.on('uncaughtException', (e) => console.error('[thikana-error] uncaught exception:', e?.stack || e));
import { initTracking } from './tracking.js';
import { registerFleetRoutes } from './fleet.js';
import { registerRoadExtrasRoutes } from './roadExtras.js';
import { registerAnswerCheckRoutes } from './answerCheck.js';
import { registerTalkRoutes } from './talk.js';
import { registerHandoffRoutes } from './handoff.js';
import { initCorridors, listCorridors } from './corridors.js';
import { geocoderMode } from './geocode.js';
import { locate } from './locator.js';
import { getCorridorJob, listCorridorJobs, setCorridorVerified, startCorridorJob } from './corridorGenerator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Treats placeholder values copied from .env.example (e.g. "your_key_here") as unset,
 * so a copied example file never makes the app call a provider with a fake key.
 */
export function scrubPlaceholderKeys(env = process.env) {
  for (const name of ['LLM_API_KEY', 'SARVAM_API_KEY', 'WHISPER_API_KEY', 'BHASHINI_API_KEY', 'BHASHINI_USER_ID', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER']) {
    const v = String(env[name] ?? '').trim();
    if (!v || /^(your_|changeme|placeholder|xxx)/i.test(v)) delete env[name];
  }
  return env;
}
scrubPlaceholderKeys();

/**
 * Where a phone should open the caller app. Phones only allow the microphone and GPS on
 * HTTPS pages, so PUBLIC_URL (a tunnel or hosted HTTPS address) is preferred; LAN
 * addresses are listed as a fallback for typing-only use.
 */
function callerUrls(env = process.env) {
  const port = Number(env.PORT) || 3000;
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => `http://${i.address}:${port}/call`);
  const pub = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return { public: pub ? `${pub}/call` : null, lan };
}

/**
 * Resolves the directory containing the built Vite frontend.
 * Supports both local workspace layout (../client/dist) and container layout.
 *
 * @param {string} [explicitDistDir]
 * @returns {string}
 */
export function resolveClientDistDir(explicitDistDir) {
  if (explicitDistDir) {
    return path.resolve(explicitDistDir);
  }

  const candidates = [
    path.resolve(__dirname, '../client/dist'),
    path.resolve(__dirname, './public'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }

  return candidates[0];
}

/**
 * Creates and configures the Express application for Thikana.
 * Loads landmark and road datasets from disk once at startup.
 *
 * @param {object} [options]
 * @param {string} [options.clientDistDir]
 * @param {string} [options.dataDir]
 * @returns {import('express').Express}
 */
let cachedCases = null;
/** The labelled phrases from tests/eval/cases.json: the script people read out when recording. */
function evalCases() {
  if (!cachedCases) {
    try { cachedCases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../tests/eval/cases.json'), 'utf8')); } catch { cachedCases = []; }
  }
  return cachedCases;
}

export function createApp(options = {}) {
  const app = express();
  const clientDistDir = resolveClientDistDir(options.clientDistDir);
  const dataDir = options.dataDir || path.resolve(__dirname, '../data');
  const dataset = loadDataset(dataDir);
  dataset.customLandmarks = [];
  initCorridors(dataset, dataDir);

  app.locals.dataset = dataset;
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(attachUser);

  // --- Auth: who may do what (guards pass through when AUTH_ENABLED is not "true") ---
  const unitIds = UNITS.map((u) => u.id);
  registerAuthRoutes(app, { unitIds });
  const dispatcherOnly = requireRole('dispatcher');
  app.get('/api/live-calls', dispatcherOnly);
  app.post('/telephony/dispatcher-confirm/:callSid', dispatcherOnly);
  app.use('/api/dispatch', dispatcherOnly);
  app.post('/api/custom-landmarks', dispatcherOnly);
  app.use('/api/driver', requireRole('driver'));

  app.get('/api/audit', dispatcherOnly, (req, res) => {
    const limit = Number(req.query.limit) || 200;
    res.json({ events: listAudit({ entityId: req.query.entityId || null, limit }) });
  });
  // Uptime monitors (UptimeRobot, Render health check): small, no login, no caller data.
  const startedAt = Date.now();
  app.get('/healthz', (_req, res) => {
    const store = storeStatus();
    const ok = store.ok !== false;
    res.status(ok ? 200 : 503).json({
      ok,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      store: store.mode,
      storeOk: ok,
      auth: authEnabled() ? 'on' : 'off',
      production: isProduction(),
    });
  });

  app.get('/api/system', (_req, res) => {
    res.json({
      store: storeStatus(), realtime: realtimeStatus(), auth: { enabled: authEnabled() }, tts: getTtsProvider(),
      callerUrl: callerUrls(), tiles: tileCacheStatus(),
      providers: providerSummary(),
      tileAttribution: process.env.TILE_ATTRIBUTION || '© OpenStreetMap contributors',
    });
  });

  app.get('/api/health', createHealthHandler({ dataSource: dataset.source }));
  app.get('/api/data', createDataHandler(dataset));
  app.post('/api/parse', createParseHandler(dataset));
  app.post('/api/resolve', createResolveHandler(dataset));
  app.post('/api/clarify', createClarifyHandler(dataset));
  app.post(
    '/api/transcribe',
    express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '10mb' }),
    createTranscribeHandler()
  );
  app.post('/api/custom-landmarks', createCustomLandmarkHandler(dataset));
  app.get('/api/corridors', (_req, res) => res.json({ corridors: listCorridors(), geocoder: geocoderMode() }));
  // --- Admin: corridors (Phase 5) ---
  const adminOnly = requireRole('admin');
  app.get('/api/admin/corridors', adminOnly, (_req, res) => res.json({ corridors: listCorridors(), jobs: listCorridorJobs() }));
  app.post('/api/admin/corridors', adminOnly, (req, res) => {
    const { name, city, from, to, aliases, ref } = req.body || {};
    if (!name || !from || !to) return res.status(400).json({ error: 'name, from and to are required.' });
    const list = Array.isArray(aliases) ? aliases : String(aliases || '').split(',').map((a) => a.trim()).filter(Boolean);
    const job = startCorridorJob({ name, city, from, to, ref, aliases: list }, { dataDir, actor: req.user?.name || 'admin' });
    return res.status(202).json({ job });
  });
  app.get('/api/admin/corridors/jobs/:id', adminOnly, (req, res) => {
    const job = getCorridorJob(req.params.id);
    return job ? res.json({ job }) : res.status(404).json({ error: 'Job not found.' });
  });
  app.post('/api/admin/corridors/:id/verify', adminOnly, (req, res) => {
    const ds = setCorridorVerified(dataDir, req.params.id, req.body?.verified !== false);
    if (!ds) return res.status(404).json({ error: 'Only generated corridors (data/corridors/<id>) can be verified here.' });
    audit('corridor.verified', { entity: 'corridor', entityId: ds.id, actor: req.user?.name || 'admin', data: { verified: ds.verified } });
    return res.json({ corridor: listCorridors().find((c) => c.id === ds.id) });
  });

  // Router only: how would Thikana locate this description, and on which corridor?
  app.post('/api/locate', async (req, res) => {
    const { text, lang, phoneLocation, corridorId } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: '"text" is required.' });
    const r = await locate({ text, lang, phoneLocation, corridorId });
    return res.json({ route: r.route, places: r.places, candidates: r.candidates.slice(0, 5), parsed: r.parsed });
  });

  // --- Phase 8: map tiles through a cache, so the demo survives bad Wi-Fi ---
  app.get('/tiles/:z/:x/:y.png', createTileHandler());

  // --- Phase 8: demo controls ---
  app.post('/api/demo/reset', dispatcherOnly, async (req, res) => {
    await resetDemo(req.user?.name || 'dispatcher');
    res.json({ ok: true });
  });
  app.post('/api/demo/scenario', dispatcherOnly, async (req, res) => {
    res.status(201).json({ calls: await loadScenario(dataset, req.user?.name || 'dispatcher') });
  });

  // --- Phase 7: real phone line (Twilio, works on a free trial) ---
  app.get('/api/phone', dispatcherOnly, (_req, res) => res.json(phoneStatus()));
  app.post('/api/phone/ring', dispatcherOnly, async (req, res) => {
    try {
      const r = await ringPhone(req.body?.to);
      audit('phone.ring', { entity: 'call', entityId: r.sid, actor: req.user?.name || 'dispatcher', data: { to: `…${r.to.slice(-4)}` } });
      res.status(201).json(r);
    } catch (e) {
      res.status(e.status || 502).json({ error: e.message, code: e.code });
    }
  });
  app.post('/api/phone/setup', adminOnly, async (req, res) => {
    try {
      const r = await configureNumber();
      audit('phone.configured', { entity: 'phone', entityId: r.number, actor: req.user?.name || 'admin', data: r });
      res.json(r);
    } catch (e) {
      res.status(e.status || 502).json({ error: e.message, code: e.code });
    }
  });

  // --- Phase 6: analytics + real-audio evaluation ---
  app.get('/api/analytics', dispatcherOnly, (req, res) => {
    const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
    res.json(computeAnalytics({ since: Date.now() - hours * 3600 * 1000 }));
  });
  app.get('/api/eval/audio', dispatcherOnly, (_req, res) => {
    res.json({ recordings: readManifest(), report: readReport(), providers: configuredProviders(), cases: evalCases() });
  });
  app.post(
    '/api/eval/recordings',
    dispatcherOnly,
    express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '10mb' }),
    (req, res) => {
      try {
        const q = req.query;
        const c = q.caseId != null ? evalCases()[Number(q.caseId)] : null;
        const item = saveRecording(req.body, {
          lang: q.lang || c?.lang, text: q.text || c?.text, expect: c?.expect || null,
          caseId: c ? Number(q.caseId) : null, recordedBy: req.user?.name || null,
          mime: req.headers['content-type'] || 'audio/wav',
        });
        audit('eval.recording', { entity: 'eval', entityId: item.id, actor: req.user?.name || 'dispatcher', data: { lang: item.lang } });
        res.status(201).json({ recording: item });
      } catch (e) {
        res.status(e.status || 500).json({ error: e.message });
      }
    }
  );
  app.delete('/api/eval/recordings/:id', dispatcherOnly, (req, res) => {
    res.status(deleteRecording(req.params.id) ? 204 : 404).end();
  });
  let evalRunning = null;
  app.post('/api/eval/audio/run', dispatcherOnly, async (req, res) => {
    if (evalRunning) return res.status(409).json({ error: 'An evaluation is already running.' });
    try {
      evalRunning = runAudioEval({ providers: req.body?.providers });
      const report = await evalRunning;
      audit('eval.audio_run', { entity: 'eval', entityId: report.ranAt, actor: req.user?.name || 'dispatcher', data: { clips: report.clips, providers: report.providers } });
      return res.json({ report });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    } finally {
      evalRunning = null;
    }
  });

  registerTelephonyRoutes(app, express, dataset, {
    reviewTimeoutMs: options.reviewTimeoutMs,
  });
  registerDispatchRoutes(app, dataset);
  registerFleetRoutes(app, { dispatcherOnly, anyStaff: requireRole('dispatcher', 'driver'), dataset });
  registerRoadExtrasRoutes(app);
  registerAnswerCheckRoutes(app);
  registerTalkRoutes(app, { dispatcherOnly, driverOnly: requireRole('driver') });
  registerCallerRoutes(app, dataset);
  registerPhoneMicRoutes(app, { dispatcherOnly });
  initTracking(dataset);
  registerHandoffRoutes(app, dispatcherOnly);
  app.post('/api/tts', createTtsHandler());

  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
  }

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found' });
    }

    const indexPath = path.join(clientDistDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }

    return next();
  });

  app.use((err, _req, res, _next) => {
    console.error('[thikana-error] request failed:', err?.stack || err?.message || err);
    res.status(500).json({ error: 'Internal server error' });
  });

  app.use((_req, res) => {
    res.status(503).send(
      'Thikana frontend build not found. Run the client build before starting the server.'
    );
  });

  return app;
}

/**
 * Starts the HTTP server on the configured port.
 *
 * @param {number|string} [port]
 * @returns {import('node:http').Server}
 */
export async function startServer(port = process.env.PORT || 3000) {
  const app = createApp();
  const { dataset } = app.locals;
  const numericPort = Number(port) || 3000;

  // Production safety: refuse unsafe settings before taking any traffic.
  const config = checkProductionConfig();
  for (const w of config.warnings) console.warn(`[thikana-config] WARNING: ${w}`);
  if (config.fatal.length) {
    throw new Error(`unsafe production settings:\n  - ${config.fatal.join('\n  - ')}`);
  }

  // Restore saved calls/jobs/pins/audit before accepting traffic (no-op without DATABASE_URL).
  await initStore({ dataset });

  const server = http.createServer(app);
  attachRealtime(server, { unitIds: UNITS.map((u) => u.id) });

  server.listen(numericPort, '0.0.0.0', () => {
    console.log(`[thikana-server] listening on http://0.0.0.0:${numericPort}`);
    console.log(
      `[thikana-server] loaded ${dataset.landmarks.length} landmarks and ${dataset.road.points.length} road points (data=${dataset.source})`
    );
    console.log(`[thikana-server] store=${storeStatus().mode} auth=${authEnabled() ? 'on' : 'off'} realtime=socket.io`);
    if (!process.env.LLM_API_KEY) {
      console.log('[thikana-server] LLM_API_KEY not set; running in offline fallback mode');
    }
  });

  const shutdown = (signal) => {
    console.log(`[thikana-server] received ${signal}, shutting down`);
    server.close(() => closeStore().finally(() => process.exit(0)));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  startServer().catch((e) => {
    console.error(`[thikana-server] failed to start: ${e.message}`);
    process.exit(1);
  });
}
