import fs from 'node:fs';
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
import { registerDispatchRoutes } from './dispatch.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Treats placeholder values copied from .env.example (e.g. "your_key_here") as unset,
 * so a copied example file never makes the app call a provider with a fake key.
 */
export function scrubPlaceholderKeys(env = process.env) {
  for (const name of ['LLM_API_KEY', 'SARVAM_API_KEY', 'WHISPER_API_KEY']) {
    const v = String(env[name] ?? '').trim();
    if (!v || /^(your_|changeme|placeholder|xxx)/i.test(v)) delete env[name];
  }
  return env;
}
scrubPlaceholderKeys();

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
export function createApp(options = {}) {
  const app = express();
  const clientDistDir = resolveClientDistDir(options.clientDistDir);
  const dataDir = options.dataDir || path.resolve(__dirname, '../data');
  const dataset = loadDataset(dataDir);
  dataset.customLandmarks = [];

  app.locals.dataset = dataset;
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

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

  registerTelephonyRoutes(app, express, dataset, {
    reviewTimeoutMs: options.reviewTimeoutMs,
  });
  registerDispatchRoutes(app);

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
    console.error('[thikana-server] unhandled error:', err?.message || err);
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
export function startServer(port = process.env.PORT || 3000) {
  const app = createApp();
  const { dataset } = app.locals;
  const numericPort = Number(port) || 3000;

  const server = app.listen(numericPort, '0.0.0.0', () => {
    console.log(`[thikana-server] listening on http://0.0.0.0:${numericPort}`);
    console.log(
      `[thikana-server] loaded ${dataset.landmarks.length} landmarks and ${dataset.road.points.length} road points (data=${dataset.source})`
    );
    if (!process.env.LLM_API_KEY) {
      console.log('[thikana-server] LLM_API_KEY not set; running in offline fallback mode');
    }
  });

  const shutdown = (signal) => {
    console.log(`[thikana-server] received ${signal}, shutting down`);
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  startServer();
}
